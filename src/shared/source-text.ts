/** An id LUDYN made, on its own or behind its kind (quest:qst_…#3): nothing a person can read. */
const OWN_ID = /^(?:[a-z-]+:)?[a-z]{2,5}_[0-9a-z]{12,}(?:#.*)?$/i;

/**
 * A lesson's source as one line: what kind it is and what it points at. Something that points at a record of LUDYN's
 * own by its id says the kind only.
 */
export const sourceText = (kind: string, ref: string): string => (ref.trim() === '' || OWN_ID.test(ref.trim()) ? kind : `${kind}：${ref}`);
