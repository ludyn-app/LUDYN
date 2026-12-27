/**
 * An amount with its unit: "30.3 點", "US$0.40". US dollars have cents, or four places when there is something smaller
 * than a cent. No texts of the interface here, so that it can be tested on its own.
 */
export function amountText(amount: number, unit: string): string {
  if (unit !== 'USD') return `${amount} ${unit}`;
  return `US$${amount.toFixed(Math.round(amount * 10_000) % 100 === 0 ? 2 : 4)}`;
}
