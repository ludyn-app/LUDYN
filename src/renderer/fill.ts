// Filling in a message's placeholders. Kept apart from i18n.ts, which needs the browser, so the tests can
// use it.
//   {name}                    the value
//   {count|# member|# members} the first part when the value is 1, the second otherwise; # is the value

const PLURAL = /\{(\w+)\|([^|{}]*)\|([^|{}]*)\}/g;
// With the quote and the full stop that follow: what was written may end its own sentence, and 「…。」。 is one stop too many.
const PLAIN = /\{(\w+)\}([」”]?)(。|\.(?=\s|$))?/g;
const ENDED = /[。！？.!?]$/;

export function fill(text: string, values: Record<string, string | number> = {}): string {
  return text
    .replace(PLURAL, (placeholder, name: string, one: string, other: string) => {
      if (!(name in values)) return placeholder;
      const value = values[name];
      return (Number(value) === 1 ? one : other).replace(/#/g, String(value));
    })
    .replace(PLAIN, (placeholder: string, name: string, quote: string, stop = '') => {
      if (!(name in values)) return placeholder;
      const value = String(values[name]);
      return value + quote + (stop !== '' && ENDED.test(value) ? '' : stop);
    });
}

/** The placeholder names in a message, plural forms counted as their name. */
export function placeholderNames(text: string): string[] {
  return [...text.matchAll(/\{(\w+)(?:\|[^|{}]*\|[^|{}]*)?\}/g)].map((match) => match[1]!).sort();
}
