import type { SettingsStore } from '../settings/settings-store.ts';

/**
 * A member made like another (a copy, a temporary helper) starts with the other's way of asking, kept as its own: the
 * project's or everyone's setting may be looser than the one the other has. When it cannot be kept, it asks first.
 */
export function asksLike(settings: SettingsStore, fromId: string, madeId: string): void {
  const mode = settings.value<string>('cli.permissionMode', fromId) === 'auto' ? 'auto' : 'ask';
  settings.update({ scope: 'member', memberId: madeId }, { 'cli.permissionMode': mode });
  if (settings.value<string>('cli.permissionMode', madeId) !== mode) settings.update({ scope: 'member', memberId: madeId }, { 'cli.permissionMode': 'ask' });
}
