import { unprocessable } from '../errors.ts';
import type { SimDefinition } from '../../shared/simulation.ts';

// What a simulation file says about itself, checked. It comes out of the sealed room and was written by a member: every
// text in it is shown to the user and read by other members, so control characters and invisible ones are taken out and
// each is cut to its length; a name that is not a plain identifier is refused.

export const NAME_MAX = 40;
export const UNIT_MAX = 10;
export const WHY_MAX = 200;
export const PARAMS_MAX = 20;
export const OUTPUTS_MAX = 10;

/** One line of plain text: no control or invisible characters, white space folded, at most `max` characters. */
export function plainText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return [...value.slice(0, 20_000).replace(/[\p{Zl}\p{Zp}\t\r\n]+/gu, ' ').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '').replace(/\s+/gu, ' ').trim()].slice(0, max).join('');
}

const bad = (message: string) => unprocessable('invalid_simulation', message);
const KEY = /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/;
/** A plain name, and not one every object already has (constructor, __proto__). */
export const isKey = (key: string) => KEY.test(key) && !(key in {});

function entries(raw: unknown, what: string, least: number, most: number): Array<[string, Record<string, unknown>]> {
  const group = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const list = Object.entries(group);
  if (list.length < least || list.length > most) throw bad(what === 'assumptions' && list.length === 0 ? 'assumptions is empty: write down at least one thing you assumed, with why.' : `${what}: ${least} to ${most} are needed, this has ${list.length}.`);
  return list.map(([key, item]) => {
    if (!isKey(key)) throw bad(`${what}: "${plainText(key, NAME_MAX)}" is not a plain name (letters, digits and _, at most 40).`);
    return [key, item && typeof item === 'object' ? (item as Record<string, unknown>) : {}];
  });
}

const labelOf = (item: Record<string, unknown>, where: string) => {
  const label = plainText(item['label'], NAME_MAX);
  if (label === '') throw bad(`${where} has no label.`);
  return label;
};

export function checkDefinition(raw: unknown): SimDefinition {
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const name = plainText(given['name'], NAME_MAX);
  if (name === '') throw bad('name is missing.');
  const inputs = entries(given['inputs'], 'inputs', 1, PARAMS_MAX).map(([key, item]) => {
    const value = item['value'];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(`inputs.${key}.value is not a number.`);
    return { key, label: labelOf(item, `inputs.${key}`), unit: plainText(item['unit'], UNIT_MAX), value };
  });
  const assumptions = entries(given['assumptions'], 'assumptions', 1, PARAMS_MAX).map(([key, item]) => {
    const value = item['value'] ?? null;
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw bad(`assumptions.${key}.value is a number, or null for one that has none.`);
    const why = plainText(item['why'], WHY_MAX);
    if (why === '') throw bad(`assumptions.${key} has no why: say in one sentence where it comes from.`);
    return { key, label: labelOf(item, `assumptions.${key}`), unit: plainText(item['unit'], UNIT_MAX), value, why };
  });
  const twice = inputs.find((one) => assumptions.some((other) => other.key === one.key));
  if (twice) throw bad(`"${twice.key}" is both an input and an assumption.`);
  const outputs = entries(given['outputs'], 'outputs', 1, OUTPUTS_MAX).map(([key, item]) => {
    const unit = plainText(item['unit'], UNIT_MAX);
    if (unit === '') throw bad(`outputs.${key} has no unit.`);
    return { key, label: labelOf(item, `outputs.${key}`), unit };
  });
  return { name, inputs, assumptions, outputs };
}
