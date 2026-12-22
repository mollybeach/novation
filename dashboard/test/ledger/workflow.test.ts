// Runs the dashboard's own code against a real Canton ledger. Start the sandbox first (see the README).
import { beforeAll, expect, test } from 'vitest';
import { sum } from '../../src/decimal';
import { Ledger } from '../../src/ledger';
import { only, ROLES, type Role } from '../../src/model';
import { createdIn, reconcile } from '../../src/reconcile';
import { Workflow } from '../../src/workflow';

const ledger = new Ledger(process.env.LEDGER_URL ?? 'http://localhost:7575');
let flow: Workflow;

const bonds = async (role: Role) => sum(only(await flow.contracts(role), 'TokenizedAsset').filter((c) => c.data.owner === flow.parties[role]).map((c) => c.data.quantity));
const cash = async (role: Role) => sum(only(await flow.contracts(role), 'StablecoinHolding').filter((c) => c.data.owner === flow.parties[role]).map((c) => c.data.amount));
const minus = (a: string, b: string) => sum([a, `-${b}`]);

async function match(quantity = '10', unitPrice = '99.5', minutes = 30) {
  const settlementId = await flow.propose({ instrument: 'UST-2Y', quantity, unitPrice, minutes });
  const proposal = only(await flow.contracts('Buyer'), 'TradeProposal').find((c) => c.data.terms.settlementId === settlementId)!;
  await flow.acceptProposal(proposal);
  return only(await flow.contracts('Agent'), 'SettlementInstruction').find((c) => c.data.terms.settlementId === settlementId)!;
}

beforeAll(async () => {
  if (!(await ledger.ready())) throw new Error('No Canton ledger is running with the Novation contracts on it');
  flow = (await Workflow.find(ledger)) ?? (await Workflow.setUp(ledger));
});

test('a trade settles both legs in one transaction, and each party sees only its own part', async () => {
  const before = { seller: [await bonds('Seller'), await cash('Seller')], buyer: [await bonds('Buyer'), await cash('Buyer')] };
  const instruction = await match('10', '99.5');
  await flow.attest(instruction.data.terms, true);
  await flow.settle(instruction);

  expect([await bonds('Seller'), await cash('Seller')]).toEqual([minus(before.seller[0]!, '10'), sum([before.seller[1]!, '995'])]);
  expect([await bonds('Buyer'), await cash('Buyer')]).toEqual([sum([before.buyer[0]!, '10']), minus(before.buyer[1]!, '995')]);

  const { settlementId } = instruction.data.terms;
  const settled = (await flow.transactions('Regulator')).find((t) => createdIn(t, 'SettlementReceipt').some((r) => r.data.terms.settlementId === settlementId))!;
  const seen = Object.fromEntries(await Promise.all(ROLES.map(async (role) => {
    const t = (await flow.transactions(role)).find((x) => x.id === settled.id);
    return [role, t ? [...new Set(t.events.flatMap((e) => (e.kind === 'created' ? [e.contract.template] : [])))].sort() : []];
  })));
  const everything = ['SettlementReceipt', 'StablecoinHolding', 'TokenizedAsset'];
  expect(seen).toEqual({
    Seller: everything, Buyer: everything, Agent: everything, Regulator: everything, Verifier: everything,
    Issuer: ['TokenizedAsset'], Custodian: ['TokenizedAsset'], Bank: ['StablecoinHolding'], Outsider: [],
  });
  for (const role of ['Seller', 'Buyer', 'Agent', 'Regulator'] as const) {
    expect(reconcile(await flow.transactions(role)).find((r) => r.terms.settlementId === settlementId)).toMatchObject({ assetDelivered: true, cashPaid: true, total: '995' });
  }
});

test('nothing settles without sign-off, or after a refusal', async () => {
  const held = [await bonds('Buyer'), await cash('Seller')];
  const instruction = await match();
  await expect(flow.settle(instruction)).rejects.toThrow('The verifier has not signed off');
  await flow.attest(instruction.data.terms, false);
  await expect(flow.settle(instruction)).rejects.toThrow('Compliance did not approve this trade');
  await flow.attest(instruction.data.terms, true);
  await expect(flow.settle(instruction)).rejects.toThrow('Compliance did not approve this trade');
  expect([await bonds('Buyer'), await cash('Seller')]).toEqual(held);
  await flow.cancel(instruction);
  const { settlementId } = instruction.data.terms;
  for (const role of ['Seller', 'Buyer'] as const) {
    const locks = (await flow.contracts(role)).filter((c) => (c.template === 'TokenizedAsset' || c.template === 'StablecoinHolding') && c.data.lock?.settlementId === settlementId);
    expect(locks).toEqual([]);
  }
});

test('a revoked credential stops settlement, and a new one lets it through', async () => {
  const instruction = await match();
  await flow.attest(instruction.data.terms, true);
  for (const c of only(await flow.contracts('Verifier'), 'InvestorCredential').filter((x) => x.data.investor === flow.parties.Buyer)) await flow.revokeCredential(c);
  await expect(flow.settle(instruction)).rejects.toThrow('The buyer has no valid credential');
  await flow.issueCredential('Buyer', 'KP');
  await expect(flow.settle(instruction)).rejects.toThrow("Investor's jurisdiction is not allowed");
  for (const c of only(await flow.contracts('Verifier'), 'InvestorCredential').filter((x) => x.data.investor === flow.parties.Buyer)) await flow.revokeCredential(c);
  await flow.issueCredential('Buyer');
  await flow.settle(instruction);
});

test('a late trade is refused, and the lock can\'t be released before it runs out', async () => {
  const instruction = await match('10', '100', 0.05);
  await flow.attest(instruction.data.terms, true);
  const locked = only(await flow.contracts('Seller'), 'TokenizedAsset').find((c) => c.data.lock?.settlementId === instruction.data.terms.settlementId)!;
  await expect(flow.release('Seller', locked)).rejects.toThrow('Lock has not expired yet');
  await new Promise((resolve) => setTimeout(resolve, 3_500));
  await expect(flow.settle(instruction)).rejects.toThrow('Settlement deadline has passed');
  await flow.cancel(instruction);
});

test('new units and cash can be issued, and redeemed for payment', async () => {
  const buyerCash = await cash('Buyer');
  const instrument = `NOTE-${crypto.randomUUID().slice(0, 8)}`; // its own bond, so earlier use of the ledger doesn't matter
  await flow.offerIssuance('Buyer', instrument, '20');
  const offer = only(await flow.contracts('Buyer'), 'IssuanceOffer').find((c) => c.data.asset.instrument === instrument)!;
  await flow.acceptIssuance('Buyer', offer);
  const held = only(await flow.contracts('Buyer'), 'TokenizedAsset').find((c) => c.data.instrument === instrument)!;
  await flow.redeem('Buyer', held);
  const claim = only(await flow.contracts('Issuer'), 'RedemptionClaim').find((c) => c.data.instrument === instrument)!;
  await expect(flow.payRedemption(claim, '101')).rejects.toThrow('exactly 2020 USD');
  await flow.offerMint('Issuer', '2020');
  await flow.acceptMint('Issuer', only(await flow.contracts('Issuer'), 'MintOffer').find((c) => sum([c.data.cash.amount]) === '2020')!);
  await flow.payRedemption(claim, '101');
  expect(await cash('Buyer')).toBe(sum([buyerCash, '2020']));
});

test('one party can\'t act for another', async () => {
  const offer = await flow.offerMint('Seller', '1');
  await expect(ledger.exercise(flow.parties.Outsider, 'MintOffer', offer, 'Mint_Accept')).rejects.toThrow();
});
