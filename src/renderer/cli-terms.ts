// The Antigravity CLI terms notice: one line, shown only while the Antigravity CLI is the chosen CLI, wherever a CLI
// is chosen: inviting a member (Cast), a member's settings (MemberDialog) and the side seat's default CLI (Settings).
// It only tells; nothing asks for agreement.

/** The notice's key while the Antigravity CLI is chosen; null for any other choice. */
export function termsNoticeFor(cli: unknown): 'say.cli.antigravityTerms' | null {
  return cli === 'antigravity' ? 'say.cli.antigravityTerms' : null;
}

/** The same for a setting: only the side seat's default CLI carries it. */
export function settingTermsNotice(key: string, value: unknown): 'say.cli.antigravityTerms' | null {
  return key === 'sideSeat.cli' ? termsNoticeFor(value) : null;
}
