import { expect, test } from 'vitest';
import { explain } from '../../src/ledger';
import type { Contract, Terms, Transaction } from '../../src/model';
import { reconcile } from '../../src/reconcile';

const terms: Terms = {
  settlementId: 'NOV-1', seller: 'S', buyer: 'B', agent: 'A', verifier: 'V', regulator: 'R', issuer: 'I',
  instrument: 'UST-2Y', quantity: '400', bank: 'K', currency: 'USD', unitPrice: '99.5', settleBy: '',
};
const receipt: Contract = { id: 'r', template: 'SettlementReceipt', data: { terms, settledAt: 'now' } };
const asset = (owner: string, quantity = '400.0000000000'): Contract => ({ id: 'a', template: 'TokenizedAsset', data: {
  issuer: 'I', owner, custodian: 'C', regulator: 'R', instrument: 'UST-2Y', quantity, lock: null,
  rules: { verifier: 'V', jurisdictions: [], accreditedOnly: true },
} });
const cash = (owner: string, amount = '39800.0000000000'): Contract => ({ id: 'c', template: 'StablecoinHolding', data: { bank: 'K', owner, regulator: 'R', currency: 'USD', amount, lock: null } });
const transaction = (id: string, ...contracts: Contract[]): Transaction => ({ id, offset: 1, at: 'now', events: contracts.map((contract) => ({ kind: 'created', contract })) });
const legs = (...t: Transaction[]) => reconcile(t).map((r) => [r.assetDelivered, r.cashPaid]);

test('a trade reconciles when both legs moved in the receipt\'s own transaction', () => {
  expect(legs(transaction('t', asset('B'), cash('S'), receipt))).toEqual([[true, true]]);
  expect(reconcile([transaction('t', asset('B'), cash('S'), receipt)])[0]!.total).toBe('39800');
});

test('a missing, short or misdirected leg is a break', () => {
  expect(legs(transaction('t', asset('B'), receipt))).toEqual([[true, false]]);
  expect(legs(transaction('t', asset('B', '399'), cash('S'), receipt))).toEqual([[false, true]]);
  expect(legs(transaction('t', asset('S'), cash('B'), receipt))).toEqual([[false, false]]);
});

test('a leg that moved in some other transaction does not count', () => {
  expect(legs(transaction('t1', cash('S')), transaction('t2', asset('B'), receipt))).toEqual([[true, false]]);
});

test('ledger errors are shown in the contract\'s own words', () => {
  const cause = 'Interpretation error: Error: User failure: UNHANDLED_EXCEPTION/DA.Exception.AssertionFailed:AssertionFailed (error category 9): Lock has expired';
  expect(explain(JSON.stringify({ code: 'DAML_FAILURE', cause }), 400)).toBe('Lock has expired');
  expect(explain(JSON.stringify({ cause: 'Contract could not be found' }), 404)).toBe('Contract could not be found');
  expect(explain('', 502)).toContain('502');
});
