import { multiply, sameAmount } from './decimal';
import type { Contract, TemplateName, Terms, Transaction } from './model';

export interface Reconciled {
  terms: Terms;
  total: string;
  at: string;
  transactionId: string;
  assetDelivered: boolean;
  cashPaid: boolean;
}

export const createdIn = <T extends TemplateName>(transaction: Transaction, template: T) =>
  transaction.events.flatMap((e) => (e.kind === 'created' && e.contract.template === template ? [e.contract as Contract<T>] : []));

/** Checks every receipt against what really moved in the same transaction. A leg that isn't there shows up as a break. */
export function reconcile(transactions: Transaction[]): Reconciled[] {
  return transactions.flatMap((transaction) => createdIn(transaction, 'SettlementReceipt').map(({ data: { terms, settledAt } }) => {
    const total = multiply(terms.quantity, terms.unitPrice);
    return {
      terms, total, at: settledAt, transactionId: transaction.id,
      assetDelivered: createdIn(transaction, 'TokenizedAsset').some(({ data: a }) =>
        a.owner === terms.buyer && a.issuer === terms.issuer && a.instrument === terms.instrument && sameAmount(a.quantity, terms.quantity)),
      cashPaid: createdIn(transaction, 'StablecoinHolding').some(({ data: c }) =>
        c.owner === terms.seller && c.bank === terms.bank && c.currency === terms.currency && sameAmount(c.amount, total)),
    };
  }));
}
