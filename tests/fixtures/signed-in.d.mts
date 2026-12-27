export const SIGNED_IN: Record<'claude-code' | 'codex', string>;
export function signedInFolder(home: string, cli: 'claude-code' | 'codex'): string;
export function signedIn(home: string): void;
