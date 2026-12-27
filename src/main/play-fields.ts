// Reading payment and password fields from the debugger's DOM tree. Kept apart from the window so it can be tested
// without Electron.

/** The autocomplete words of password and payment fields. */
export const SENSITIVE_AUTOCOMPLETE: readonly string[] = ['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-name', 'cc-given-name', 'cc-family-name'];

/** A node of the debugger's DOM tree (DOM.getDocument with pierce): only what the scan needs. */
export interface DomNode {
  nodeName: string;
  attributes?: string[];
  frameId?: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
  templateContent?: DomNode;
}

/**
 * Payment or password fields anywhere in one session's DOM tree, shadow roots (open and closed) and same-process
 * frames included. A frame whose document is not in the tree must be a cross-site frame with a session of its own
 * (`hasSession`); one without is unreadable.
 */
export function scanDom(root: DomNode, hasSession: (frameId: string) => boolean): { found: boolean; unreadable: boolean } {
  let found = false;
  let unreadable = false;
  const stack: DomNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const attributes = new Map<string, string>();
    const list = node.attributes ?? [];
    for (let at = 0; at + 1 < list.length; at += 2) attributes.set(list[at]!.toLowerCase(), list[at + 1]!);
    const name = node.nodeName.toUpperCase();
    if (name === 'INPUT' && (attributes.get('type') ?? '').trim().toLowerCase() === 'password') found = true;
    const words = (attributes.get('autocomplete') ?? '').toLowerCase().split(/\s+/);
    if (SENSITIVE_AUTOCOMPLETE.some((word) => words.includes(word))) found = true;
    if (/^(IFRAME|FRAME|OBJECT|EMBED|FENCEDFRAME|PORTAL)$/.test(name) && node.frameId && !node.contentDocument && !hasSession(node.frameId)) unreadable = true;
    if (node.contentDocument) stack.push(node.contentDocument);
    if (node.templateContent) stack.push(node.templateContent);
    for (const child of node.shadowRoots ?? []) stack.push(child);
    for (const child of node.children ?? []) stack.push(child);
  }
  return { found, unreadable };
}
