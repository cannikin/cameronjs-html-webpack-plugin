const path = require("path");
const fs = require("fs");
const utils = require("./utils");

// \r? so that files saved with Windows (CRLF) line endings match too
const CONTENT_FOR_REGEX = /@@contentFor\(['"](.*?)['"],\r?\n(.*?)\r?\n\)/gs;
const LAYOUT_CONTENT_FOR_REGEX = /@@content\(['"](.*?)['"]/g;
// matches the rest of the line too, so that removing a declaration removes its whole line
const LAYOUT_REGEX = /^@@layout\(["'](.*?)["'](?:,\s*({[^\n]*}\s*))?\).*$/m;

class CameronJSHtmlWebpackPlugin {
  constructor(config) {
    this.source = config.source; // source from the context
    this.layouts = config.layouts; // source from the context
    this.context = null;
    this.compilation = null;
    this.destination = config.destination;

    // handlers
    this.process = this.process.bind(this);
  }

  processFile(compilation, file) {
    let content = fs.readFileSync(file, "utf-8");
    compilation.fileDependencies.add(file);
    return this.processPartials(this.processLayouts(content));
  }

  // replaces instances of @@content("name") in a layout with @@contentFor("name", ...) from the content

  processNamedContent(layout, content) {
    let newLayout = layout;

    // look for named content hooks @@content("name") in the layout
    if (layout.match(LAYOUT_CONTENT_FOR_REGEX)) {
      let matches = [];
      let contentFors = {};

      // look for named content hooks @@contentFor("name", ...) in the content itself
      if (content.match(CONTENT_FOR_REGEX)) {
        while ((matches = CONTENT_FOR_REGEX.exec(content))) {
          contentFors[matches[1]] = matches[2];
        }
      }

      // replace any @@content("name") or @@content('name') with the requisite @@contentFor
      // (passed as a function so that $ patterns like $& in it are left as they are)
      if (Object.keys(contentFors).length) {
        for (let name in contentFors) {
          newLayout = newLayout.replace(
            new RegExp(`@@content\\((['"])${utils.escapeRegExp(name)}\\1\\)`),
            () => contentFors[name]
          );
        }
      }
    }

    // replace any remaining @@content("name") with nothing
    newLayout = newLayout.replace(/@@content\(['"].*?['"]\)/g, "");

    return newLayout;
  }

  // replaces instances of @@content in the layout with the actual body of the content

  processMainContent(layout, content) {
    let newContent = content;

    // remove any instances of @@contentFor("name", ...) in the body of the content
    newContent = newContent.replace(CONTENT_FOR_REGEX, "");

    // passed as a function so that $ patterns like $& in the content are left as they are
    return layout.replace(/@@content$/m, () => newContent);
  }

  // wraps the content in the layout named by its @@layout declaration. A layout can declare a
  // @@layout of its own, in which case the result is wrapped again, all the way up the chain

  processLayouts(content) {
    let match = content.match(LAYOUT_REGEX);
    let vars = match && utils.parseVars(match[2]);

    // remove the page's @@layout declaration, once, so that any other line starting with
    // @@layout in the page (in a <pre> block, say) is left alone at every level of the chain
    content = content.replace(LAYOUT_REGEX, "");
    const namedContent = [content];
    const seen = [];

    while (match) {
      const name = match[1];

      if (seen.includes(name)) {
        this.addError(`Layout ${name} is nested inside itself (${seen.concat(name).join(" -> ")})`);
        break;
      }
      seen.push(name);

      const layoutPath = path.join(this.context, this.layouts, `${name}.html`);
      let layoutContent;
      try {
        layoutContent = fs.readFileSync(layoutPath, "utf-8");
      } catch (e) {
        this.addError(`Could not find layout "${name}"`);
        break;
      }

      // pull out the layout's own @@layout declaration (if any) before its variables are replaced
      match = layoutContent.match(LAYOUT_REGEX);
      layoutContent = layoutContent.replace(LAYOUT_REGEX, "");

      // process any partials that might be in the layout itself
      layoutContent = this.processPartials(layoutContent);

      // replace any variables in the layout passed in the @@layout call
      layoutContent = utils.replaceVars(layoutContent, vars);

      // replace named @@content sections, like @@content("hero"), with any @@contentFor from
      // the page or from a layout further down the chain (closest to the page wins)
      layoutContent = this.processNamedContent(layoutContent, namedContent.join("\n"));

      // replace main @@content in the layout with the actual content that was just passed in
      content = this.processMainContent(layoutContent, content);

      if (match) {
        // the parent layout gets this layout's @@contentFor sections and its variables, with
        // the ones passed in from further down the chain taking precedence
        namedContent.unshift(layoutContent);
        vars = utils.mergeVars(utils.parseVars(match[2]), vars);
      }
    }

    return content;
  }

  processPartials(content) {
    const includeRegex = new RegExp(
      /^\s*@@include\(([^,)]*)(?:,\s*({[\W\w\s\d:,\[\]{}"]*}\s*))?\)/,
      "gm"
    );

    content = content.replace(includeRegex, (reg, partial, args) => {
      let partialPath = path.join(this.context, partial.replace(/['"]/g, ""));
      const basename = path.basename(partialPath);
      partialPath = partialPath.replace(basename, `_${basename}`);

      try {
        return utils.replaceVars(fs.readFileSync(`${partialPath}.html`, "utf-8").toString(), args);
      } catch (e) {
        this.addError(`Could not find partial ${partial}`);
        return "";
      }
    });

    return content;
  }

  // reported as a webpack error (once, even if several pages hit it), so the build fails with a
  // non-zero exit code but --watch keeps running. Also logged, because in --watch webpack only
  // prints errors again when the JS bundle changed
  addError(text) {
    const message = `[Layouts] ${text}`;
    if (!this.compilation.errors.some(error => error.message === message)) {
      this.compilation.errors.push(new Error(message));
      utils.logger.error(` ${text}`);
    }
  }

  process(compilation, callback) {
    const { context } = this.compiler.options;
    this.compilation = compilation;
    this.context = path.join(context, this.source);
    const files = utils.getRequiredFiles(this.context, "");

    utils.logger.info(`Working on ${files.length} .html files`);

    files.forEach(file => {
      const sourcePath = path.join(this.context, file);
      const destinationPath = this.destination ? path.join(this.destination, file) : file;
      const layoutsPath = path.join(this.context, this.layouts);
      const content = this.processFile(compilation, sourcePath);

      if (
        !sourcePath.match(new RegExp(`${layoutsPath}/`)) &&
        !path.basename(sourcePath).match(/^_/)
      ) {
        compilation.assets[destinationPath] = {
          source: () => content,
          size: () => content.length
        };
      }
    });

    callback();
  }

  apply(compiler) {
    this.compiler = compiler;
    compiler.hooks.emit.tapAsync("CameronJSHtmlWebpackPlugin", this.process);
  }
}

module.exports = CameronJSHtmlWebpackPlugin;
