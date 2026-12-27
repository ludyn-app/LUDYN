import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkContent, diffContent, LIMITS, type StyleContent } from '../../src/core/art/style-content.ts';

// The style book's content checks and its difference between versions (third version, 2, 5; a first version is
// not marked item by item).

const given = new Set(['ref_a', 'ref_b', 'ref_c']);
const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'none';
};
const draft = (over: Record<string, unknown> = {}) => ({
  colours: [{ hex: 'e8a04b', label: '暖橘・光' }, { hex: '#2F4858', label: '深藍灰・影' }],
  keywords: ['逆光', '暖色描邊'],
  do: [{ text: '逆光加暖色描邊', ref: 'ref_a' }, '背景低飽和、角色飽和'],
  dont: [{ text: '整片高對比冷光' }],
  takes: [{ ref: 'ref_a', text: '取它的光' }],
  ...over,
});

describe('a member draft is checked in core', () => {
  test('cleaned: colours upper case with #, plain strings as items without a reference', () => {
    const content = checkContent(draft(), given);
    assert.deepEqual(content.colours, [{ hex: '#E8A04B', label: '暖橘・光' }, { hex: '#2F4858', label: '深藍灰・影' }]);
    assert.deepEqual(content.dos, [{ text: '逆光加暖色描邊', refId: 'ref_a' }, { text: '背景低飽和、角色飽和', refId: null }]);
    assert.deepEqual(content.takes, [{ refId: 'ref_a', text: '取它的光' }]);
  });
  test('out of bounds is refused: no colour, a bad colour, too many, too long, repeats, a reference it was not given', () => {
    assert.equal(code(() => checkContent(draft({ colours: [] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ colours: [{ hex: 'orange', label: 'x' }] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ colours: Array.from({ length: LIMITS.colours + 1 }, () => ({ hex: '#000000', label: 'x' })) }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ keywords: ['光'.repeat(LIMITS.keyword + 1)] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ keywords: ['逆光', '逆光'] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ do: [{ text: 'x', ref: 'ref_noai' }] }), given)), 'invalid_style_book', 'a reference not given (marked no AI use, or not in the direction)');
    assert.equal(code(() => checkContent(draft({ takes: [{ ref: 'ref_z', text: 'x' }] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ takes: [{ ref: 'ref_a', text: 'x' }, { ref: 'ref_a', text: 'y' }] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ dont: [{ text: '冷'.repeat(LIMITS.item + 1) }] }), given)), 'invalid_style_book');
    assert.equal(code(() => checkContent(draft({ dont: [{ text: '冷'.repeat(LIMITS.item) }] }), given)), 'none', 'at the limit');
  });
});

describe('the difference from the version in effect', () => {
  const one: StyleContent = checkContent(draft(), given);

  test('a first version: nothing to compare, no marks, nothing counted', () => {
    const diff = diffContent(null, one);
    assert.deepEqual(diff.counts, { changed: 0, added: 0, removed: 0 });
    assert.ok([...diff.colours, ...diff.keywords, ...diff.dos, ...diff.donts, ...diff.takes].every((item) => item.mark === 'same'));
  });

  test('changed, added and removed, item by item, with what a changed colour was', () => {
    const two = checkContent(
      draft({
        colours: [{ hex: '#E39A3F', label: '暖橘・光' }, { hex: '#2F4858', label: '深藍灰・影' }, { hex: '#7FB7A4', label: '薄荷・點綴' }],
        keywords: ['逆光', '粗描邊'],
        dont: [],
        takes: [{ ref: 'ref_a', text: '取它的光：逆光加暖色描邊' }, { ref: 'ref_b', text: '取它的比例' }],
      }),
      given,
    );
    const diff = diffContent(one, two);
    assert.deepEqual(diff.colours.map((c) => [c.hex, c.mark, c.was ?? null]), [['#E39A3F', 'changed', '#E8A04B'], ['#2F4858', 'same', null], ['#7FB7A4', 'added', null]]);
    assert.deepEqual(diff.keywords.map((k) => [k.text, k.mark]), [['逆光', 'same'], ['粗描邊', 'added'], ['暖色描邊', 'removed']]);
    assert.deepEqual(diff.donts.map((d) => [d.text, d.mark]), [['整片高對比冷光', 'removed']]);
    assert.deepEqual(diff.takes.map((t) => [t.refId, t.mark, t.was ?? null]), [['ref_a', 'changed', '取它的光'], ['ref_b', 'added', null]]);
    assert.deepEqual(diff.counts, { changed: 2, added: 3, removed: 2 });
  });

  test('a colour renamed but the same hex is changed, with its old name', () => {
    const renamed = checkContent(draft({ colours: [{ hex: '#E8A04B', label: '暖橘・主光' }, { hex: '#2F4858', label: '深藍灰・影' }] }), given);
    assert.deepEqual(diffContent(one, renamed).colours[0], { hex: '#E8A04B', label: '暖橘・主光', mark: 'changed', was: '暖橘・光' });
  });

  test('the same content: no marks', () => {
    assert.deepEqual(diffContent(one, one).counts, { changed: 0, added: 0, removed: 0 });
  });
});
