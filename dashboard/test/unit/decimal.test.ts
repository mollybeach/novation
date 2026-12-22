import { expect, test } from 'vitest';
import { format, fromUnits, multiply, sameAmount, sum, toUnits } from '../../src/decimal';

test('keeps amounts exact where floating point would drift', () => {
  expect(sum(['0.1', '0.2'])).toBe('0.3');
  expect(multiply('9007199254740993', '1.01')).toBe('9097271247288402.93');
  expect(multiply('400.0000000000', '99.875')).toBe('39950');
});

test('treats the ledger\'s padded amounts as the same number', () => {
  expect(sameAmount('40000.0000000000', '40000')).toBe(true);
  expect(sameAmount('40000.0000000001', '40000')).toBe(false);
});

test('refuses a total that would need rounding, and text that is not an amount', () => {
  expect(() => multiply('0.0000000001', '0.1')).toThrow(/decimal places/);
  for (const bad of ['', '1e5', '1,000', '.5', '1.', '1.00000000001', 'abc']) expect(() => toUnits(bad)).toThrow(/not an amount/);
});

test('writes amounts for people', () => {
  expect(format('500000.0000000000')).toBe('500,000');
  expect(format('1234567.5000000000')).toBe('1,234,567.5');
  expect(format('999')).toBe('999');
  expect(fromUnits(toUnits('-0.5'))).toBe('-0.5');
});
