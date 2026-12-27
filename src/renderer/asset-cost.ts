import type { QuestCost } from '../shared/api-types.ts';
import { amountText } from './asset-amount.ts';
import { t } from './i18n.ts';

/**
 * A cost in words, always with how it is known: "30 點（手動填）", "US$0.40（預估）". "Not known" is never shown as zero, and
 * amounts in different units are shown one by one, never added.
 */
export function costText(cost: Pick<QuestCost, 'source' | 'unit' | 'amount'> & { count?: number; also?: { unit: string; amount: number } }): string {
  // "US$0.40（預估）・45 credits（…回報）": the service said only its own points.
  if (cost.also) return [costText({ ...cost, also: undefined }), costText({ ...cost.also, source: 'reported' })].join('・');
  if (cost.amount === null) return (cost.count ?? 1) > 1 ? t('say.asset.costUnknownMany', { n: cost.count! }) : t('say.asset.costUnknown');
  if (cost.amount === 0 && cost.unit === '') return t('name.asset.cost.none');
  return t('say.asset.costWith', { amount: amountText(cost.amount, cost.unit), source: t(`name.asset.source.${cost.source}`) });
}
