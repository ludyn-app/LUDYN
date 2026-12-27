import ui from '@assets/fonts/LUDYNUI-500.ttf?url';
import mono from '@assets/fonts/LUDYNMono-400.ttf?url';

// The letters of the napkin and the whiteboard. The drawing package names its own fonts in every drawing; LUDYN does
// not ship them (their licences are not clear), so those names stand for LUDYN's own two here, and drawings made before
// stay as they are. The package's own list of font files is taken out when LUDYN is built (electron.vite.config.ts), so
// nothing is asked for that is not there. Imported before the package.

const NAMES: ReadonlyArray<[string, string]> = [...['Excalifont', 'Xiaolai', 'Virgil', 'Nunito', 'Lilita One', 'Liberation Sans'].map((name): [string, string] => [name, ui]), ...['Comic Shanns', 'Cascadia'].map((name): [string, string] => [name, mono])];
for (const [name, file] of NAMES) document.fonts.add(new FontFace(name, `url("${file}") format("truetype")`, { weight: '100 900' }));

// Where the package looks for anything else of its own: LUDYN's own pages, never a CDN.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL('napkin-kit/', document.baseURI).href;
