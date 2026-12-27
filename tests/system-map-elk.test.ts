import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import { arrangeLevel, feedbackEdges, hintsFrom, layoutLevel, type ElkLike, type Hints, type Level, type LevelNode } from '../src/shared/system-map-elk.ts';

// The whiteboard page's layout with elkjs, checked on a 30-node game-economy map on two levels with loops: after one
// change to ONE node the other nodes move less than 40 px on average and none changes layer, pinned nodes move 0, the
// other levels do not move, nothing overlaps; then 20 changes in a row.

const ELK = createRequire(import.meta.url)('elkjs/lib/elk.bundled.js') as new () => ElkLike;
const elk = new ELK();
const LIMIT = 40;

const N = (id: string, label: string): LevelNode => ({ id, label });
const E = (source: string, target: string) => ({ id: `${source}>${target}`, source, target });

/** A game economy as map levels. */
function economy(): Record<'top' | 'craft' | 'market', Level> {
  return {
    top: {
      nodes: [N('login', '每日登入'), N('quest', '任務'), N('battle', '戰鬥'), N('drop', '掉落'), N('wallet', '金幣錢包'), N('inventory', '背包庫存'), N('shop', '商店'), N('craft', '製作'), N('market', '交易市場'), N('upgrade', '角色升級')],
      edges: [E('login', 'wallet'), E('login', 'quest'), E('quest', 'battle'), E('battle', 'drop'), E('drop', 'wallet'), E('drop', 'inventory'), E('wallet', 'shop'), E('shop', 'inventory'), E('inventory', 'craft'), E('craft', 'inventory'), E('inventory', 'market'), E('market', 'wallet'), E('wallet', 'upgrade'), E('upgrade', 'battle'), E('quest', 'wallet')],
    },
    craft: {
      nodes: [N('c-mat', '材料'), N('c-recipe', '配方'), N('c-station', '工作台'), N('c-queue', '製作佇列'), N('c-roll', '品質擲骰'), N('c-out', '成品'), N('c-fail', '失敗回收'), N('c-xp', '製作經驗'), N('c-level', '製作等級'), N('c-fee', '手續費')],
      edges: [E('c-mat', 'c-station'), E('c-recipe', 'c-station'), E('c-station', 'c-queue'), E('c-fee', 'c-queue'), E('c-queue', 'c-roll'), E('c-roll', 'c-out'), E('c-roll', 'c-fail'), E('c-fail', 'c-mat'), E('c-out', 'c-xp'), E('c-xp', 'c-level'), E('c-level', 'c-roll'), E('c-level', 'c-recipe')],
    },
    market: {
      nodes: [N('m-list', '上架'), N('m-price', '定價'), N('m-book', '掛單簿'), N('m-match', '撮合'), N('m-tax', '交易稅'), N('m-seller', '賣家收入'), N('m-buyer', '買家取得'), N('m-history', '成交紀錄'), N('m-avg', '均價指標'), N('m-expire', '掛單過期')],
      edges: [E('m-list', 'm-book'), E('m-price', 'm-book'), E('m-book', 'm-match'), E('m-match', 'm-tax'), E('m-tax', 'm-seller'), E('m-match', 'm-buyer'), E('m-match', 'm-history'), E('m-history', 'm-avg'), E('m-avg', 'm-price'), E('m-book', 'm-expire'), E('m-expire', 'm-list')],
    },
  };
}

type Edit = [string, (level: Level) => string];
const remove = (level: Level, id: string) => {
  level.nodes = level.nodes.filter((node) => node.id !== id);
  level.edges = level.edges.filter((edge) => edge.source !== id && edge.target !== id);
  return id;
};
const rename = (level: Level, id: string, label: string) => {
  level.nodes.find((node) => node.id === id)!.label = label;
  return id;
};
const EDITS: Record<'top' | 'craft' | 'market', Edit[]> = {
  top: [
    ['add: drop → rare drop', (level) => (level.nodes.push(N('rare', '稀有掉落')), level.edges.push(E('drop', 'rare')), 'rare')],
    ['rename: shop', (level) => rename(level, 'shop', '限時商店（每週輪替）')],
    ['remove: upgrade', (level) => remove(level, 'upgrade')],
    ['loop: market → quest', (level) => (level.edges.push(E('market', 'quest')), 'market')],
  ],
  craft: [
    ['add: product → durability', (level) => (level.nodes.push(N('c-dura', '耐久度')), level.edges.push(E('c-out', 'c-dura')), 'c-dura')],
    ['rename: quality roll', (level) => rename(level, 'c-roll', '品質擲骰（含保底機制）')],
    ['remove: fee', (level) => remove(level, 'c-fee')],
  ],
  market: [
    ['add: match → fee', (level) => (level.nodes.push(N('m-fee', '撮合手續費')), level.edges.push(E('m-match', 'm-fee')), 'm-fee')],
    ['rename: average', (level) => rename(level, 'm-avg', '7 日均價指標')],
    ['loop: history → list', (level) => (level.edges.push(E('m-history', 'm-list')), 'm-history')],
  ],
};
/** The person dragged these before the changes (pinned from then on). */
const DRAGGED = { top: ['login', 'inventory'], craft: ['c-xp'], market: ['m-seller'] };

const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

function ranks(placed: Hints, ids: string[]): Record<string, number> {
  const layers = [...new Set(ids.map((id) => placed[id]!.layer!))].sort((a, b) => a - b);
  const rank = new Map(layers.map((layer, index) => [layer, index]));
  return Object.fromEntries(ids.map((id) => [id, rank.get(placed[id]!.layer!)!]));
}

function overlapping(placed: Hints): string[] {
  const boxes = Object.entries(placed);
  const out: string[] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [ia, a] = boxes[i]!;
      const [ib, b] = boxes[j]!;
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) out.push(`${ia}/${ib}`);
    }
  return out;
}

function measure(before: Hints, after: Hints, changed: string, locked: string[]) {
  const ids = Object.keys(after).filter((id) => before[id] && id !== changed);
  const rb = ranks(before, ids);
  const ra = ranks(after, ids);
  const moves = ids.map((id) => distance(before[id]!, after[id]!));
  return {
    avg: moves.reduce((a, b) => a + b, 0) / (moves.length || 1),
    layerChanged: ids.filter((id) => rb[id] !== ra[id]),
    lockedMax: Math.max(0, ...locked.filter((id) => after[id] && before[id]).map((id) => distance(before[id]!, after[id]!))),
    overlaps: overlapping(after),
  };
}

describe('the whiteboard layout with elkjs (layout-acceptance, rewritten)', async () => {
  const boards = economy();
  const base: Record<string, Hints> = {};
  // Each level laid out once, then the person drags, then once more: the picture the changes start from.
  for (const [key, level] of Object.entries(boards)) {
    const placed = await layoutLevel(elk, level, {});
    for (const id of DRAGGED[key as keyof typeof DRAGGED]) {
      const node = level.nodes.find((one) => one.id === id)!;
      node.locked = true;
      node.x = placed[id]!.x + 30;
      node.y = placed[id]!.y + 50;
    }
    base[key] = await layoutLevel(elk, level, hintsFrom(placed));
  }

  for (const [key, edits] of Object.entries(EDITS)) {
    for (const [name, edit] of edits) {
      test(`${key}: ${name}: others move < ${LIMIT} px on average, keep their layer; pinned and other levels do not move; no overlap`, async () => {
        const level = structuredClone(boards[key as keyof typeof boards]);
        const changed = edit(level);
        const after = await layoutLevel(elk, level, hintsFrom(base[key]!));
        const m = measure(base[key]!, after, changed, DRAGGED[key as keyof typeof DRAGGED]);
        assert.ok(m.avg < LIMIT, `average move ${m.avg.toFixed(1)} px`);
        assert.deepEqual(m.layerChanged, []);
        assert.equal(m.lockedMax, 0);
        assert.deepEqual(m.overlaps, []);
        for (const [other, otherLevel] of Object.entries(boards)) {
          if (other === key) continue;
          const again = await layoutLevel(elk, otherLevel, hintsFrom(base[other]!));
          for (const id of Object.keys(again)) assert.equal(distance(again[id]!, base[other]![id]!), 0, `${other}/${id} moved`);
        }
      });
    }
  }

  test('20 changes in a row on the top level, each measured against the one before', async () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let level = structuredClone(boards.top);
    let now = base['top']!;
    let k = 0;
    for (let step = 0; step < 20; step++) {
      level = structuredClone(level);
      const free = level.nodes.filter((node) => !node.locked);
      const pick = free[Math.floor(random() * free.length)]!;
      const roll = random();
      let changed: string;
      if (roll < 0.45) {
        changed = `s${++k}`;
        level.nodes.push(N(changed, `新系統 ${k}`));
        level.edges.push(E(pick.id, changed));
      } else if (roll < 0.65) {
        changed = pick.id;
        pick.label += '（調整）';
      } else if (roll < 0.8 && free.length > 6) {
        changed = remove(level, pick.id);
      } else {
        const other = level.nodes[Math.floor(random() * level.nodes.length)]!;
        changed = pick.id;
        level.edges.push(E(pick.id, other.id));
      }
      const after = await layoutLevel(elk, level, hintsFrom(now));
      const m = measure(now, after, changed, DRAGGED.top);
      assert.ok(m.avg < LIMIT, `step ${step + 1}: average move ${m.avg.toFixed(1)} px`);
      assert.deepEqual(m.layerChanged, [], `step ${step + 1}`);
      assert.equal(m.lockedMax, 0, `step ${step + 1}`);
      assert.deepEqual(m.overlaps, [], `step ${step + 1}`);
      now = after;
    }
  });

  test('the same graph always gives the same picture, and loops are read off the layers', async () => {
    const one = await layoutLevel(elk, economy().top, {});
    const two = await layoutLevel(elk, economy().top, {});
    assert.deepEqual(one, two);
    const back = feedbackEdges(economy().top, one);
    assert.ok(back.has('upgrade>battle') || back.has('craft>inventory') || back.has('market>wallet'), [...back].join(', '));
  });

  test('Auto-arrange: pinned nodes stay exactly, the rest are anchored on where they were and touch no pinned node', async () => {
    const level = economy().top;
    const first = await arrangeLevel(elk, level.nodes, level.edges);
    const nodes = level.nodes.map((node) => ({ ...node, x: first[node.id]!.x, y: first[node.id]!.y }));
    nodes[2] = { ...nodes[2]!, locked: true, x: 2000, y: -400 };
    const again = await arrangeLevel(elk, nodes, level.edges);
    assert.equal(again['battle'], undefined);
    // Anchored: arranging an arranged map again leaves the others where they were.
    for (const node of nodes) if (!node.locked) assert.ok(distance(again[node.id]!, node as { x: number; y: number }) < 1, node.id);
  });
});
