// Metro may also read ../src/shared, so the phone checks notes with the same code as the computer, and ../assets for
// the logo. The fonts go in through expo-font in app.json.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [path.resolve(__dirname, '..', 'src', 'shared'), path.resolve(__dirname, '..', 'assets', 'branding')];
// Files outside mobile/ (the logo, ../src/shared) find their packages in mobile/node_modules: looking upward from
// them would not reach it.
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
// Never take a package from the repo root's node_modules (the desktop app's, in the main checkout): the phone's
// versions are only those in mobile/node_modules. Nested node_modules inside mobile/ still resolve as usual.
const rootModules = path
  .resolve(__dirname, '..', 'node_modules')
  .split(/[\\/]/)
  .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('[\\\\/]');
config.resolver.blockList = [].concat(config.resolver.blockList ?? [], new RegExp(`^${rootModules}[\\\\/]`));
module.exports = config;
