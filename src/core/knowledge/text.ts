// Text helpers for knowledge.

const CJK = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]/;

/**
 * The words full-text search stores and looks for: runs of Chinese (and Japanese, Korean)
 * characters become overlapping pairs ("存檔卡頓" → "存檔 檔卡 卡頓"; a single character stays
 * itself); letters and digits become lower-case words. FTS5 has no Chinese word splitting.
 */
export function searchTokens(text: string): string[] {
  const tokens: string[] = [];
  let run = '';
  let word = '';
  const flushRun = () => {
    const chars = [...run];
    if (chars.length === 1) tokens.push(chars[0]!);
    for (let i = 0; i + 1 < chars.length; i++) tokens.push(chars[i]! + chars[i + 1]!);
    run = '';
  };
  const flushWord = () => {
    if (word !== '') tokens.push(word.toLowerCase());
    word = '';
  };
  for (const ch of text.normalize('NFKC')) {
    if (CJK.test(ch)) {
      flushWord();
      run += ch;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      flushRun();
      word += ch;
    } else {
      flushRun();
      flushWord();
    }
  }
  flushRun();
  flushWord();
  return tokens;
}

/** An FTS5 query that matches any of the given phrases (each phrase: all its tokens, in order). */
/**
 * The full-text query: every phrase as a phrase, and every word of every phrase on its own, joined by OR, for bm25
 * to rank. A whole phrase still comes first; a question asked in other words still finds the lessons that share
 * some of its words. Words are what searchTokens makes: runs of letters and digits, lower case, and Chinese (CJK)
 * cut into overlapping pairs of characters.
 */
export function anyWordQuery(phrases: readonly string[]): string {
  const quote = (token: string) => `"${token.replace(/"/g, '""')}"`;
  const parts: string[] = [];
  for (const phrase of phrases) {
    const tokens = searchTokens(phrase);
    if (tokens.length === 0) continue;
    parts.push(quote(tokens.join(' ')));
    for (const token of tokens) parts.push(quote(token));
  }
  return [...new Set(parts)].join(' OR ');
}

export function matchQuery(phrases: readonly string[]): string {
  const parts = phrases
    .map((phrase) => searchTokens(phrase))
    .filter((tokens) => tokens.length > 0)
    .map((tokens) => `"${tokens.map((token) => token.replace(/"/g, '""')).join(' ')}"`);
  return [...new Set(parts)].join(' OR ');
}

export interface Sentence {
  start: number;
  end: number;
}

/**
 * Splits a brain dump into sentences without AI: at line breaks, at 。！？；!?; and at list
 * bullets. Every character outside a sentence is only white space or the bullet itself,
 * so the sentences cover the whole text.
 */
export function splitSentences(text: string): Sentence[] {
  const sentences: Sentence[] = [];
  let start = 0;
  const push = (end: number) => {
    let from = start;
    let to = end;
    while (from < to && /\s/.test(text[from]!)) from++;
    // A list bullet at the start of a line is not part of the sentence.
    const bullet = /^([-*•・‧·]|\d+[.)、]|[（(]?\d+[）)])\s*/.exec(text.slice(from, to));
    if (bullet) from += bullet[0].length;
    while (to > from && /\s/.test(text[to - 1]!)) to--;
    if (to > from) sentences.push({ start: from, end: to });
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\n') push(i + 1);
    else if ('。！？；!?;'.includes(ch)) {
      // Keep closing quotes and repeated marks with the sentence.
      let end = i + 1;
      while (end < text.length && '」』）)"\'。！？!?'.includes(text[end]!)) end++;
      push(end);
      i = end - 1;
    } else if (ch === '.' && (i + 1 === text.length || /\s/.test(text[i + 1]!)) && !/\d/.test(text[i - 1] ?? '')) {
      push(i + 1);
    }
  }
  push(text.length);
  return sentences;
}
