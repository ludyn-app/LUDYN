// The wiki's markdown subset as HTML and Markdown, for the export. The window draws the same
// rules with React (WikiPanel.tsx BlockText). Text is always escaped first, so nothing in a
// block ever becomes HTML of its own.

export type FormatKind = 'text' | 'heading' | 'list' | 'table' | 'embed';

export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const inline = (text: string) =>
  escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

export function blockToHtml(kind: FormatKind, content: string): string {
  if (kind === 'heading') return `<h2>${inline(content)}</h2>`;
  if (kind === 'embed') return `<p class="embed">${escapeHtml(content)}</p>`;
  if (kind === 'table') {
    const rows = content.split('\n').filter((line) => line.trim() !== '').map((line) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
    return `<table>${rows.map((cells, row) => `<tr>${cells.map((cell) => (row === 0 ? `<th>${inline(cell)}</th>` : `<td>${inline(cell)}</td>`)).join('')}</tr>`).join('')}</table>`;
  }
  const out: string[] = [];
  const lines = content.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.startsWith('```')) {
      const code: string[] = [];
      for (index++; index < lines.length && !lines[index]!.startsWith('```'); index++) code.push(lines[index]!);
      out.push(`<pre>${escapeHtml(code.join('\n'))}</pre>`);
      continue;
    }
    if (/^(- |\d+\. )/.test(line)) {
      const ordered = !line.startsWith('- ');
      const items: string[] = [];
      for (; index < lines.length && /^(- |\d+\. )/.test(lines[index]!); index++) items.push(lines[index]!.replace(/^(- |\d+\. )/, ''));
      index--;
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (line !== '') out.push(`<p>${inline(line)}</p>`);
  }
  return out.join('\n');
}

export function blockToMarkdown(kind: FormatKind, content: string): string {
  if (kind === 'heading') return `## ${content}`;
  if (kind === 'table') {
    const rows = content.split('\n').filter((line) => line.trim() !== '').map((line) => `| ${line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()).join(' | ')} |`);
    if (rows.length === 0) return '';
    const columns = rows[0]!.split('|').length - 2;
    return [rows[0], `|${' --- |'.repeat(columns)}`, ...rows.slice(1)].join('\n');
  }
  return content;
}

/** A file name from a title: what Windows allows, plus the page id so two pages never share one. */
export const exportName = (title: string, pageId: string) => `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 60) || 'page'}-${pageId.slice(-6)}`;
