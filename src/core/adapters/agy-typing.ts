// What agy's input box takes. Measured with the real agy 1.6.1 (2026-12-26): of what is typed or pasted into it, letters
// of any script and the usual full-width punctuation stay, and nearly every other sign outside ASCII is dropped without a
// word ("…", "·", "—", curly quotes, arrows, "×", "①", "★"). On its command line (-i) nothing is dropped. So what LUDYN
// types into agy has such signs written with ASCII; one that is not here is dropped by agy as before.
const WRITTEN: Record<string, string> = {
  '…': '...', '⋯': '...', '·': '-', '•': '*', '‧': '-', '—': '--', '–': '-', '―': '--', '‑': '-', '−': '-', '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '′': "'", '″': '"',
  '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '⇐': '<=', '↑': '(up)', '↓': '(down)', '×': 'x', '÷': '/', '±': '+/-', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~=', '√': 'sqrt', '∞': '(infinity)',
  '°': ' deg', '℃': ' deg C', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '©': '(c)', '®': '(R)', '™': '(TM)', '§': 'section ', '✓': '[v]', '✔': '[v]', '✅': '[v]', '✗': '[x]', '✘': '[x]', '✕': '[x]', '❌': '[x]', '⚠': '(!)',
  '■': '*', '□': '[ ]', '●': '*', '○': 'o', '◆': '*', '◇': '*', '★': '*', '☆': '*', '▲': '^', '▼': 'v', '▶': '>', '◀': '<', '※': '*', '─': '-', '│': '|', '└': '`-', '├': '|-', '┬': '+', '\u3000': ' ', '\u00a0': ' ', '\u2028': '\n', '\u2029': '\n',
};

/** `text` with the signs agy's box drops written so that it takes them. */
export function typableInAgy(text: string): string {
  return [...text]
    .map((sign) => {
      const code = sign.codePointAt(0)!;
      if (code < 0x80) return sign;
      if (code >= 0x2460 && code <= 0x2473) return `(${code - 0x245f})`;
      return WRITTEN[sign] ?? sign;
    })
    .join('');
}
