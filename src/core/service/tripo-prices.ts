import type { TripoOrder } from './tripo.ts';

// What Tripo's own price page said on the day below (https://developers.tripo3d.ai/en/pricing), for the estimate shown
// before anything is sent. The real cost is what Tripo reports for the job. When the page changes: change the numbers
// and the day together.

export const TRIPO_PRICES_ON = '2026-12-19';
/** After this many days the window says the price list may be out of date. */
export const TRIPO_PRICES_OLD_DAYS = 60;

/** US dollars, for the one model LUDYN asks for (H3.1, v3.1-20260211). */
const FROM_TEXT = 0.1;
const FROM_PICTURE = 0.2;
const TEXTURE = 0.1;
const LOW_POLY = 0.1;

export interface TripoEstimate {
  amount: number;
  unit: 'USD';
  pricesOn: string;
  pricesOld: boolean;
}

export function estimateTripo(order: TripoOrder, now: number): TripoEstimate {
  const cents = [order.picture ? FROM_PICTURE : FROM_TEXT, order.texture ? TEXTURE : 0, order.lowPoly ? LOW_POLY : 0].reduce((sum, one) => sum + Math.round(one * 100), 0);
  return { amount: cents / 100, unit: 'USD', pricesOn: TRIPO_PRICES_ON, pricesOld: now - Date.parse(TRIPO_PRICES_ON) > TRIPO_PRICES_OLD_DAYS * 24 * 60 * 60 * 1000 };
}
