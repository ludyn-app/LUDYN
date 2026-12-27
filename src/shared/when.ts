/** Today and yesterday by their names, anything else by its date; always with the time. `locale` is the reader's. */
export function whenIn(at: Date, now: Date, locale: string): string {
  const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = (date: Date) => Math.floor(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 86_400_000);
  const ago = day(now) - day(at);
  if (ago === 0 || ago === 1) return `${new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-ago, 'day')} ${time}`;
  return at.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' });
}
