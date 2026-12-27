import path from 'node:path';

/**
 * Where the browser extension's folder is. An installed LUDYN has it beside the app archive, in
 * resources/browser-extension (scripts/package-app.mjs extraResource), never the source folder it was built from. A run
 * from source uses the repository's own resources/browser-extension, and the settings page says that it is the copy for
 * development.
 */
export function extensionFolderFor(where: { packaged: boolean; resourcesPath: string; appPath: string }): { extensionFolder: string; extensionFolderInstalled: boolean } {
  return where.packaged
    ? { extensionFolder: path.join(where.resourcesPath, 'browser-extension'), extensionFolderInstalled: true }
    : { extensionFolder: path.join(where.appPath, 'resources', 'browser-extension'), extensionFolderInstalled: false };
}
