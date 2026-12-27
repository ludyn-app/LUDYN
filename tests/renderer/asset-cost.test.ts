import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amountText } from '../../src/renderer/asset-amount.ts';

// How an amount reads: in its own unit, dollars with cents.
test('an amount with its unit', () => {
  assert.equal(amountText(30.3, '點'), '30.3 點');
  assert.equal(amountText(0.4, 'USD'), 'US$0.40');
  assert.equal(amountText(0.29, 'USD'), 'US$0.29');
  assert.equal(amountText(0.0125, 'USD'), 'US$0.0125');
  assert.equal(amountText(120, 'USD'), 'US$120.00');
});
