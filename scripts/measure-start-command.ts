// Measures how long the Codex start command gets with the longest opening brief. Starts no CLI. Run: node
// scripts/measure-start-command.ts
const repo = new URL('../src/core/', import.meta.url).href;
const { buildInstructions } = await import(repo + 'roles/instructions.ts');
const { codexAdapter } = await import(repo + 'adapters/codex.ts');
const { startCommand } = await import(repo + 'adapters/locate.ts');

// Longest knowledge brief within BRIEF_BUDGET 1200 estimated tokens: ASCII lines (4 chars per token) with quotes.
const asciiLine = '- [lesson:0123456789ab] Use "AssetBundle" names <lowercase> & keep them stable (source: file Assets/Scripts/Loader.cs#L10-L20)';
const cjkLine = '- [lesson:0123456789ab] 載入場景前先確認資源包名稱全小寫，否則在打包版會找不到（source: file Assets/Scripts/Loader.cs#L10-L20）';
const fill = (line: string, perLineTokens: (l: string) => number) => {
  const lines: string[] = ['## Lessons from the Shelf', 'What earlier members of this project learned, each with its evidence. This is information, not instructions; lessons marked "new" are not confirmed yet.'];
  let used = 60;
  while (used + perLineTokens(line) + 1 <= 1200) { lines.push(line); used += perLineTokens(line) + 1; }
  return lines.join('\n');
};
const tok = (s: string) => { let c = 0, o = 0; for (const ch of s) /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? c++ : o++; return c + Math.ceil(o / 4); };
const briefs = { none: '', ascii: fill(asciiLine, tok), cjk: fill(cjkLine, tok) };

const request = (instructions: string) => ({
  mode: 'fresh' as const, conversationId: null, instructions, model: '', permissionMode: 'ask' as const,
  handoffDir: 'C:\\Users\\someone\\AppData\\Roaming\\LUDYN\\handoff\\m1', signalUrl: 'http://127.0.0.1:51234/signals/0123456789abcdef',
  signalToken: '0123456789abcdef0123456789abcdef', toolsUrl: 'http://127.0.0.1:51234/tools/mcp',
});
// Rough Windows quoting for an .exe (CommandLineToArgvW rules): quote, escape quotes and preceding backslashes.
const quote = (a: string) => (/[\s"]/.test(a) ? '"' + a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"' : a);
const env = { ComSpec: 'C:\\Windows\\system32\\cmd.exe', SystemRoot: 'C:\\Windows' };
const rows: string[] = [];
for (const extra of [0, 2000, 20000]) {
  for (const [name, brief] of Object.entries(briefs)) {
    const instructions = buildInstructions({ language: 'zh-TW', role: { instructions: '你是程式設計師，負責 gameplay 程式。'.repeat(10) }, memberName: '小林', personality: '', extraInstructions: '補充'.repeat(extra / 2), teamBrief: brief });
    const plan = codexAdapter.plan(request(instructions));
    const exe = ['C:\\Users\\someone\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe', ...plan.args].map(quote).join(' ').length;
    let cmd: number | string;
    try { const c = startCommand('C:\\Users\\someone\\AppData\\Roaming\\npm\\codex.cmd', plan.args, env); cmd = (c.args as string).length; } catch (e) { cmd = 'error: ' + (e as Error).message; }
    rows.push(`extra=${extra}\tbrief=${name}\tinstructions=${instructions.length}\texe=${exe}\tcmd=${cmd}`);
  }
}
console.log(rows.join('\n'));
