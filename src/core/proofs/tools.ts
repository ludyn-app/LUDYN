import { ApiError } from '../errors.ts';
import type { Proofs } from './proofs.ts';

// The two member tools for sending for proof (#19). Their parameters, answers, descriptions and the two sentences
// members read on a refusal are the reviewed ones. Tool descriptions are in English like every other LUDYN tool;
// the refusals follow the member's reply language.

const REFUSAL = {
  proof_rounds_used_up: {
    'zh-TW': '這張票根已經連續 2 輪沒過，不能再送驗；已經放到⟦user⟧的桌面。',
    en: "This ticket has failed 2 rounds in a row and cannot be sent again; it is on ⟦user⟧'s desk.",
  },
  proof_no_exhibit: {
    'zh-TW': '這一項沒有 LUDYN 收的證物，不能判通過或不通過。',
    en: 'This item has no exhibit from LUDYN, so it cannot be judged passed or failed.',
  },
} as const;

type Language = 'zh-TW' | 'en';

/** A refusal members read in their own language (the two reviewed ones); others keep the core's own message. */
function inLanguage(error: unknown, language: Language): never {
  if (error instanceof ApiError && error.code in REFUSAL) throw new ApiError(error.status, error.code, REFUSAL[error.code as keyof typeof REFUSAL][language]);
  throw error;
}

export function proofTools(proofs: Proofs, languageOf: (memberId: string) => Language): Array<{ name: string; description: string; inputSchema: Record<string, unknown>; run(memberId: string, args: Record<string, unknown>): unknown }> {
  const text = { type: 'string' };
  return [
    {
      name: 'send_for_proof',
      description:
        "Send this round's changes for proof. List what to check and the expected result; a machine-judged item names a check recipe ⟦user⟧ registered. LUDYN runs the recipes and collects the exhibits itself; the results come to your drawer. This tool does not wait for them.",
      inputSchema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            items: {
              type: 'object',
              properties: { description: text, kind: { type: 'string', enum: ['machine', 'read', 'hands_on'] }, expected: text, recipe: text },
              required: ['description', 'kind', 'expected'],
            },
          },
        },
        required: ['items'],
      },
      run: async (memberId, args) => {
        try {
          const sent = await proofs.send({ memberId, by: 'member', items: args['items'] });
          return { proof_slip_id: sent.id, status: 'waiting', round: sent.round };
        } catch (error) {
          inLanguage(error, languageOf(memberId));
        }
      },
    },
    {
      name: 'judge_proof_item',
      description:
        'Give your judgment on one item of a proof slip handed to you: passed or failed, with one reason. Judge only from the exhibits LUDYN collected; an item with no exhibit cannot be judged. If the expected result seems wrong, ask instead of changing it.',
      inputSchema: {
        type: 'object',
        properties: { proof_slip_id: text, item: { type: 'integer', minimum: 1 }, ruling: { type: 'string', enum: ['passed', 'failed'] }, reason: text },
        required: ['proof_slip_id', 'item', 'ruling', 'reason'],
      },
      run: (memberId, args) => {
        try {
          const item = Number(args['item']);
          const slip = proofs.judge(memberId, { slipId: String(args['proof_slip_id'] ?? ''), item, ruling: args['ruling'], reason: args['reason'] });
          return { proof_slip_id: slip.id, item, ruling: slip.items.find((one) => one.n === item)?.ruling ?? null, slip_status: slip.state === 'done' ? slip.result : slip.state };
        } catch (error) {
          inLanguage(error, languageOf(memberId));
        }
      },
    },
  ];
}
