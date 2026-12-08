const fs = require("fs");
const modulePath = require("path");

const logger = (function() {
  return {
    info: msg => console.log("\x1b[34m%s\x1b[0m", "[info] [Layouts]" + msg),
    error: msg => console.error("\x1b[31m%s\x1b[0m", "[error] [Layouts]" + msg)
  };
})();

function is_dir(path) {
  try {
    return fs.lstatSync(path).isDirectory();
  } catch (e) {
    return false;
  }
}

function replaceVars(content, args) {
  const substituteArgs = args =>
    content.replace(/@@(?!(content|include))([\w.]+)/g, varName => {
      return varName
        .substring(2)
        .split(".")
        .reduce((acc, key) => acc[key], args);
    });

  if (args) {
    try {
      content = substituteArgs(typeof args === "string" ? JSON.parse(args) : args);
    } catch (e) {
      logger.error(e);
      return content;
    }
  }

  return content;
}

// turns the JSON variables passed to @@layout into an object, or undefined if none were passed
function parseVars(args) {
  if (!args) {
    return undefined;
  }

  try {
    return JSON.parse(args);
  } catch (e) {
    logger.error(e);
    return undefined;
  }
}

// escapes a string so that it can be matched literally inside a RegExp
function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// combines the variables of a parent and child, with the child's values taking precedence
function mergeVars(parentVars, childVars) {
  if (!parentVars || !childVars) {
    return parentVars || childVars;
  }

  return Object.assign({}, parentVars, childVars);
}

function getRequiredFiles(context, path) {
  let requiredFiles = [];
  let files = fs.readdirSync(modulePath.join(context, path));

  files.forEach(file => {
    const filePath = modulePath.join(context, path, file);

    if (is_dir(filePath)) {
      requiredFiles = getRequiredFiles(context, modulePath.join(path, file)).concat(requiredFiles);
    } else {
      /\.html$/.test(file) && (requiredFiles = requiredFiles.concat(modulePath.join(path, file)));
    }
  });

  return requiredFiles;
}

module.exports = {
  escapeRegExp,
  logger,
  getRequiredFiles,
  mergeVars,
  parseVars,
  replaceVars
};
