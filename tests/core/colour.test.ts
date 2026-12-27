import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deltaE2000, IN_PALETTE, labOf, nearestMain } from '../../src/shared/colour.ts';

// CIEDE2000 against all 34 rows of Sharma, Wu and Dalal's published test data (2005), and the sRGB to Lab
// conversion against well-known values.

test('CIEDE2000: Sharma et al. test pairs', () => {
  const pairs: Array<[[number, number, number], [number, number, number], number]> = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
    [[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
    [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1],
    [[50, -1.1848, -84.8006], [50, 0, -82.7485], 1],
    [[50, -0.9009, -85.5211], [50, 0, -82.7485], 1],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, -1, 2], [50, 0, 0], 2.3669],
    [[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
    [[50, 2.49, -0.001], [50, -2.49, 0.001], 7.1792],
    [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
    [[50, 2.49, -0.001], [50, -2.49, 0.0012], 7.2195],
    [[50, -0.001, 2.49], [50, 0.0009, -2.49], 4.8045],
    [[50, -0.001, 2.49], [50, 0.001, -2.49], 4.8045],
    [[50, -0.001, 2.49], [50, 0.0011, -2.49], 4.7461],
    [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[50, 2.5, 0], [61, -5, 29], 22.8977],
    [[50, 2.5, 0], [56, -27, -3], 31.903],
    [[50, 2.5, 0], [58, 24, 15], 19.4535],
    [[50, 2.5, 0], [50, 3.1736, 0.5854], 1],
    [[50, 2.5, 0], [50, 3.2972, 0], 1],
    [[50, 2.5, 0], [50, 1.8634, 0.5757], 1],
    [[50, 2.5, 0], [50, 3.2592, 0.335], 1],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.263],
    [[61.2901, 3.7196, -5.3901], [61.4292, 2.248, -4.962], 1.8731],
    [[35.0831, -44.1164, 3.7933], [35.0232, -40.0716, 1.5901], 1.8645],
    [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
    [[36.4612, 47.858, 18.3852], [36.2715, 50.5065, 21.2231], 1.4146],
    [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
    [[90.9257, -0.5406, -0.9208], [88.6381, -0.8985, -0.7239], 1.5381],
    [[6.7747, -0.2908, -2.4247], [5.8714, -0.0985, -2.2286], 0.6377],
    [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ];
  assert.equal(pairs.length, 34);
  for (const [a, b, expected] of pairs) assert.ok(Math.abs(deltaE2000(a, b) - expected) < 0.0001, `${a} / ${b}: ${deltaE2000(a, b)} vs ${expected}`);
  assert.equal(deltaE2000([60, 10, -5], [60, 10, -5]), 0);
});

test('sRGB to Lab: white, black, a mid grey and pure red', () => {
  const close = (got: number[], want: number[], tolerance = 0.05) => got.every((value, index) => Math.abs(value - want[index]!) < tolerance);
  assert.ok(close(labOf('#FFFFFF'), [100, 0, 0]), String(labOf('#FFFFFF')));
  assert.ok(close(labOf('#000000'), [0, 0, 0]));
  assert.ok(close(labOf('#808080'), [53.585, 0, 0]), String(labOf('#808080')));
  assert.ok(close(labOf('#FF0000'), [53.24, 80.09, 67.2], 0.1), String(labOf('#FF0000')));
});

test('nearest main colour: within 10 is in the palette, far is not; no main colours means nothing to compare', () => {
  const main = [{ hex: '#E39A3F', label: '暖橘・光' }, { hex: '#2F4858', label: '深藍灰・影' }, { hex: '#7FB7A4', label: '薄荷・點綴' }];
  const [same, near, far] = nearestMain(['#E39A3F', '#30495A', '#5AD1FF'], main);
  assert.deepEqual([same!.nearest!.label, same!.inPalette], ['暖橘・光', true]);
  assert.deepEqual([near!.nearest!.label, near!.inPalette], ['深藍灰・影', true]);
  assert.equal(far!.inPalette, false, `#5AD1FF is ${far!.deltaE} from ${far!.nearest!.hex}`);
  assert.ok(far!.deltaE! > IN_PALETTE);
  assert.equal(IN_PALETTE, 10, 'Y7: within 10 counts as in the palette (pre-reviewed number)');
  // The edge itself: two greys one step apart, 9.97 and 10.02 from their main colours. Any other limit fails one of them.
  const under = nearestMain(['#A2A2A2'], [{ hex: '#848484', label: 'x' }])[0]!;
  const over = nearestMain(['#686868'], [{ hex: '#4C4C4C', label: 'x' }])[0]!;
  assert.ok(under.deltaE! > 9.9 && under.deltaE! < 10, String(under.deltaE));
  assert.ok(over.deltaE! > 10 && over.deltaE! < 10.1, String(over.deltaE));
  assert.deepEqual([under.inPalette, over.inPalette], [true, false]);
  assert.deepEqual(nearestMain(['#123456'], []), [{ hex: '#123456', nearest: null, deltaE: null, inPalette: false }]);
});
