// English that may appear on the Chinese interface: names, keys, commands, formats, and the one term the role texts
// keep in English ("shader"). Shared by smoke-p2 (settings and dialogs) and smoke-look (every page at three widths) and
// smoke-motion (the settings' appearance tab). MCP is a protocol's name, like CLI. Windows is the system's name; its
// setting is quoted in Chinese (「動畫效果」). Git is the name of the Git page, like git and LFS; "commit" is the word used
// as it is in both languages. Antigravity CLI and its command agy (`agy models`) are a product and a command, like
// Codex. The cast cards' badges: CLI short names and the model names of the catalog. "Skill" is kept as it is. A model
// list's source address and the raw effort values next to their Chinese words (「高（high）」) are shown so the user can
// match them with the CLI's own documentation. "context" and "token" are kept in English on the Chinese interface.
// "ctx" is the card's short form of context in the game feel's chosen design; "LUDYN-Member" is the git trailer's key,
// written as git will write it (Git priority 2-2). YOLO is the feature's own name in both languages (the top bar switch
// and its stamp). The trigger's two fields on a lesson give commands and a folder as examples. Tripo and Gemini are the
// names of services, in the privacy text on the about page.
export const ALLOWED_ENGLISH =
  /Remove-Item|git clean|Library\/\*\*|LUDYN-Member|YOLO|ctx|commit|GitHub|Git|repo|App|https?:\/\/[^\s，）)]+|LUDYN|context|token|xhigh|ultra|low|medium|high|max|[Ss]kill|CC|CX|AG|sonnet|opus|haiku|fable|Antigravity|Gemini|Tripo|agy models|agy|Claude Code|VS Code|code --goto|cursor --goto|\{file\}|\{line\}|Codex|CLI|MCP|Enter|Shift|Ctrl|Alt|Esc|JSON|settings\.jsonc|PROVENANCE|npm run licenses|MIT|English|Wuli|english-project|sent after the turn|FAKE|READY|signal|start|ask|echo|turn-started|needs-answer|PNG|JPEG|WebP|GIF|MB|UI|[A-Z]:\|x64|electron|react|scheduler|node-pty|ws|xterm|addon|shader|Down|Tab|Windows|git|LFS|\bF\d+\b|\d/g;

/** What a page shows outside terminals, file paths, package lists and the model menus (their notes quote each CLI's
 * documentation in English; the picker's Context, ON and OFF are words of its reviewed design). */
export function pageTextForLanguageCheck() {
  const copy = document.body.cloneNode(true);
  for (const element of copy.querySelectorAll('[data-testid="terminal"], [data-testid="about-packages"], [data-testid="about-fonts"], pre, code, details, [data-testid="project-path"], [data-testid="cli-found"], .xterm, [data-testid="model-select"]')) element.remove();
  return copy.innerText;
}
