// Every step of the business process, each submitted as the one party that is allowed to take it.
import { atLeast, multiply, toUnits } from './decimal';
import { Ledger, LedgerError } from './ledger';
import { only, ROLES, type Contract, type Lock, type Parties, type Role, type Terms } from './model';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();

export const CURRENCY = 'USD';

export interface TradeInput { instrument: string; quantity: string; unitPrice: string; minutes: number }

export class Workflow {
  constructor(private readonly ledger: Ledger, readonly parties: Parties) {}

  /** The parties from an earlier run on this ledger, or null if it hasn't been set up. */
  static async find(ledger: Ledger): Promise<Workflow | null> {
    const known = await ledger.parties();
    const found = ROLES.map((role) => known.find((p) => p.startsWith(`${role}::`)));
    return found.every(Boolean) ? new Workflow(ledger, Object.fromEntries(ROLES.map((role, i) => [role, found[i]])) as Parties) : null;
  }

  /** Creates the parties and an opening position: 1,000 bonds with the seller and 500,000 in cash with the buyer. */
  static async setUp(ledger: Ledger): Promise<Workflow> {
    const known = await ledger.parties();
    const parties = {} as Parties;
    for (const role of ROLES) parties[role] = known.find((p) => p.startsWith(`${role}::`)) ?? await ledger.allocateParty(role);
    const flow = new Workflow(ledger, parties);
    await flow.issueCredential('Seller');
    await flow.issueCredential('Buyer');
    await flow.offerIssuance('Seller', 'UST-2Y', '1000');
    await flow.offerMint('Buyer', '500000');
    await flow.acceptAll('Seller');
    await flow.acceptAll('Buyer');
    const offer = await ledger.create(parties.Seller, 'CustodyOffer', {
      proposed: { client: parties.Seller, custodian: parties.Custodian, regulator: parties.Regulator, instrument: 'UST-2Y', perTradeLimit: '400' },
    });
    await ledger.exercise(parties.Custodian, 'CustodyOffer', offer, 'Custody_Accept');
    return flow;
  }

  roleOf(party: string): Role | undefined { return ROLES.find((role) => this.parties[role] === party); }
  contracts(role: Role) { return this.ledger.contracts(this.parties[role]); }
  transactions(role: Role) { return this.ledger.transactions(this.parties[role]); }

  issueCredential(investor: Role, jurisdiction = 'US', accredited = true) {
    const p = this.parties;
    return this.ledger.create(p.Verifier, 'InvestorCredential', {
      verifier: p.Verifier, investor: p[investor], relyingParties: [p.Agent], jurisdiction, accredited, expiresAt: fromNow(365 * DAY),
    });
  }

  revokeCredential(c: Contract<'InvestorCredential'>) { return this.ledger.exercise(this.parties.Verifier, 'InvestorCredential', c.id, 'Credential_Revoke'); }

  offerIssuance(investor: Role, instrument: string, quantity: string) {
    const p = this.parties;
    return this.ledger.create(p.Issuer, 'IssuanceOffer', {
      asset: {
        issuer: p.Issuer, owner: p[investor], custodian: p.Custodian, regulator: p.Regulator, instrument, quantity,
        rules: { verifier: p.Verifier, jurisdictions: ['US', 'GB'], accreditedOnly: true }, lock: null,
      },
    });
  }

  offerMint(owner: Role, amount: string) {
    const p = this.parties;
    return this.ledger.create(p.Bank, 'MintOffer', {
      cash: { bank: p.Bank, owner: p[owner], regulator: p.Regulator, currency: CURRENCY, amount, lock: null },
    });
  }

  async acceptIssuance(investor: Role, offer: Contract<'IssuanceOffer'>) {
    const credentialCid = await this.credentialOf(investor, investor);
    return this.ledger.exercise(this.parties[investor], 'IssuanceOffer', offer.id, 'Issuance_Accept', { credentialCid });
  }

  acceptMint(owner: Role, offer: Contract<'MintOffer'>) { return this.ledger.exercise(this.parties[owner], 'MintOffer', offer.id, 'Mint_Accept'); }

  private async acceptAll(role: Role) {
    const seen = await this.contracts(role);
    for (const offer of only(seen, 'IssuanceOffer')) await this.acceptIssuance(role, offer);
    for (const offer of only(seen, 'MintOffer')) await this.acceptMint(role, offer);
  }

  /** The seller sets the assets aside first, so the offer is backed the moment the buyer sees it. */
  async propose(input: TradeInput): Promise<string> {
    const p = this.parties;
    multiply(input.quantity, input.unitPrice);
    if (!(input.minutes > 0)) throw new LedgerError('The time to settle must be more than zero minutes');
    const asset = only(await this.contracts('Seller'), 'TokenizedAsset')
      .filter((c) => c.data.owner === p.Seller && !c.data.lock && c.data.instrument === input.instrument && atLeast(c.data.quantity, input.quantity))
      .sort((a, b) => (toUnits(a.data.quantity) < toUnits(b.data.quantity) ? -1 : 1))[0];
    if (!asset) throw new LedgerError(`The seller has no single free holding of ${input.quantity} ${input.instrument}`);
    const settlementId = `NOV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const terms: Terms = {
      settlementId, seller: p.Seller, buyer: p.Buyer, agent: p.Agent, verifier: p.Verifier, regulator: p.Regulator,
      issuer: asset.data.issuer, instrument: input.instrument, quantity: input.quantity,
      bank: p.Bank, currency: CURRENCY, unitPrice: input.unitPrice, settleBy: fromNow(input.minutes * MINUTE),
    };
    const made = await this.ledger.exercise(p.Seller, 'TokenizedAsset', asset.id, 'Asset_Lock', { lockQuantity: input.quantity, newLock: this.lockFor(terms) });
    const locked = only(made, 'TokenizedAsset').find((c) => c.data.lock);
    if (!locked) throw new LedgerError('The asset was not locked');
    await this.ledger.create(p.Seller, 'TradeProposal', { terms, assetCid: locked.id });
    return settlementId;
  }

  async acceptProposal(proposal: Contract<'TradeProposal'>) {
    const { terms } = proposal.data;
    const p = this.parties;
    const total = multiply(terms.quantity, terms.unitPrice);
    const holdings = only(await this.contracts('Buyer'), 'StablecoinHolding').filter((c) => c.data.owner === p.Buyer);
    // Cash already locked for this trade means an earlier try stopped half way: carry on from there.
    let cash = holdings.find((c) => c.data.lock?.settlementId === terms.settlementId);
    if (!cash) {
      const free = holdings.filter((c) => !c.data.lock && c.data.currency === terms.currency && atLeast(c.data.amount, total))
        .sort((a, b) => (toUnits(a.data.amount) < toUnits(b.data.amount) ? -1 : 1))[0];
      if (!free) throw new LedgerError(`The buyer has no single free holding of ${total} ${terms.currency}`);
      const made = await this.ledger.exercise(p.Buyer, 'StablecoinHolding', free.id, 'Cash_Lock', { lockAmount: total, newLock: this.lockFor(terms) });
      cash = only(made, 'StablecoinHolding').find((c) => c.data.lock);
    }
    if (!cash) throw new LedgerError('The cash was not locked');
    return this.ledger.exercise(p.Buyer, 'TradeProposal', proposal.id, 'Proposal_Accept', { cashCid: cash.id });
  }

  rejectProposal(c: Contract<'TradeProposal'>) { return this.ledger.exercise(this.parties.Buyer, 'TradeProposal', c.id, 'Proposal_Reject'); }
  withdrawProposal(c: Contract<'TradeProposal'>) { return this.ledger.exercise(this.parties.Seller, 'TradeProposal', c.id, 'Proposal_Withdraw'); }

  attest(terms: Terms, approved: boolean) {
    return this.ledger.create(this.parties.Verifier, 'ComplianceAttestation', {
      verifier: terms.verifier, settlementId: terms.settlementId, seller: terms.seller, buyer: terms.buyer,
      agent: terms.agent, regulator: terms.regulator, approved, note: approved ? 'Screening passed' : 'Screening did not pass',
    });
  }

  async settle(instruction: Contract<'SettlementInstruction'>) {
    const seen = only(await this.contracts('Agent'), 'ComplianceAttestation')
      .filter((c) => c.data.settlementId === instruction.data.terms.settlementId);
    // A refusal always wins over an approval of the same trade.
    const attestation = seen.find((c) => !c.data.approved) ?? seen[0];
    if (!attestation) throw new LedgerError('The verifier has not signed off on this trade yet');
    return this.ledger.exercise(this.parties.Agent, 'SettlementInstruction', instruction.id, 'Instruction_Settle', {
      attestationCid: attestation.id, buyerCredentialCid: await this.credentialOf('Buyer', 'Agent'),
    });
  }

  cancel(c: Contract<'SettlementInstruction'>) { return this.ledger.exercise(this.parties.Agent, 'SettlementInstruction', c.id, 'Instruction_Cancel'); }

  /** Takes back a holding whose lock has run out. */
  release(owner: Role, c: Contract<'TokenizedAsset'> | Contract<'StablecoinHolding'>) {
    return this.ledger.exercise(this.parties[owner], c.template, c.id, c.template === 'TokenizedAsset' ? 'Asset_UnlockExpired' : 'Cash_UnlockExpired');
  }

  redeem(owner: Role, c: Contract<'TokenizedAsset'>) { return this.ledger.exercise(this.parties[owner], 'TokenizedAsset', c.id, 'Asset_Redeem'); }

  async payRedemption(claim: Contract<'RedemptionClaim'>, redemptionPrice: string) {
    const p = this.parties;
    const total = multiply(claim.data.quantity, redemptionPrice);
    const cash = only(await this.contracts('Issuer'), 'StablecoinHolding')
      .find((c) => c.data.owner === p.Issuer && !c.data.lock && toUnits(c.data.amount) === toUnits(total));
    if (!cash) throw new LedgerError(`The issuer needs a holding of exactly ${total} ${CURRENCY}. The bank can mint one.`);
    return this.ledger.exercise(p.Issuer, 'RedemptionClaim', claim.id, 'Redemption_Pay', { cashCid: cash.id, redemptionPrice });
  }

  private async credentialOf(investor: Role, reader: Role): Promise<string> {
    const found = only(await this.contracts(reader), 'InvestorCredential').find((c) => c.data.investor === this.parties[investor]);
    if (!found) throw new LedgerError(`The ${investor.toLowerCase()} has no valid credential`);
    return found.id;
  }

  /** The lock outlives the deadline by a minute, so a trade settled at the last second still finds both legs in place. */
  private lockFor(terms: Terms): Lock {
    return {
      settlementId: terms.settlementId, holders: [terms.seller, terms.buyer, terms.agent],
      expiresAt: new Date(Date.parse(terms.settleBy) + MINUTE).toISOString(),
    };
  }
}
