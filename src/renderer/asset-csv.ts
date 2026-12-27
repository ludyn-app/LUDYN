/**
 * A table as CSV that Excel and Google Sheets open as it is: a mark that says UTF-8, CRLF, every cell in quotes. Names and
 * notes come from files and outside tools, so one that a sheet would run as a formula is kept as text with a ' before it.
 */
export function csvOf(rows: ReadonlyArray<readonly string[]>): string {
  const cell = (text: string) => `"${(/^\s*[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  return `\ufeff${rows.map((row) => `${row.map(cell).join(',')}\r\n`).join('')}`;
}
