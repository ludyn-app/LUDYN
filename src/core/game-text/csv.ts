// CSV as RFC 4180 has it, written here (no package): a field with a comma, a quote or a newline stands in quotes, a quote
// inside is written twice. Read with commas, semicolons or tabs, whichever the first row uses (Excel writes semicolons in
// some regions, and tabs when asked for text).

export type CsvRead = { state: 'ok'; rows: string[][]; /** The line each row begins at. */ lines: number[] } | { state: 'quote'; line: number };

const SEPARATORS = [',', ';', '\t'];

/** The separator found most often in the first row, outside quotes. */
function separatorOf(text: string): string {
  const counts = new Map(SEPARATORS.map((one) => [one, 0]));
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '\n') break;
    else if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1);
  }
  return SEPARATORS.reduce((best, one) => (counts.get(one)! > counts.get(best)! ? one : best));
}

/** Every row with something in it. A quote that is never closed is an error with the line it opened on. */
export function readCsv(text: string): CsvRead {
  const separator = separatorOf(text);
  const rows: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let line = 1;
  let rowLine = 1;
  let at = 0;
  const end = () => {
    if (row.some((field) => field !== '')) {
      rows.push(row);
      lines.push(rowLine);
    }
    row = [];
  };
  while (at <= text.length) {
    let field = '';
    if (text[at] === '"') {
      const opened = line;
      for (at += 1; ; at += 1) {
        const char = text[at];
        if (char === undefined) return { state: 'quote', line: opened };
        if (char === '"') {
          if (text[at + 1] !== '"') break;
          at += 1;
        } else if (char === '\n') line += 1;
        field += char;
      }
      at += 1;
    }
    // Unquoted, or what a careless writer left after the closing quote.
    const start = at;
    while (at < text.length && text[at] !== separator && text[at] !== '\n') at += 1;
    const next = text[at];
    field += text.slice(start, next === '\n' && text[at - 1] === '\r' && at > start ? at - 1 : at);
    row.push(field);
    at += 1;
    if (next === separator) continue;
    end();
    if (next === undefined) break;
    line += 1;
    rowLine = line;
  }
  return { state: 'ok', rows, lines };
}

const field = (text: string) => (/[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text);
export const writeCsv = (rows: ReadonlyArray<readonly string[]>, bom: boolean): string => `${bom ? '\ufeff' : ''}${rows.map((row) => `${row.map(field).join(',')}\r\n`).join('')}`;

/** A spreadsheet takes a text that begins so for a formula. Only counted and said: the text is never changed. */
export const looksLikeFormula = (text: string): boolean => /^[=+\-@]/.test(text);
