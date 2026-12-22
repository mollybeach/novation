// The Daml templates, as the ledger's web API writes them in JSON.
export type Party = string;

export const ROLES = ['Issuer', 'Seller', 'Buyer', 'Agent', 'Verifier', 'Custodian', 'Bank', 'Regulator', 'Outsider'] as const;
export type Role = (typeof ROLES)[number];
export type Parties = Record<Role, Party>;

export interface Lock { settlementId: string; holders: Party[]; expiresAt: string }
export interface EligibilityRules { verifier: Party; jurisdictions: string[]; accreditedOnly: boolean }

export interface TokenizedAsset {
  issuer: Party; owner: Party; custodian: Party; regulator: Party;
  instrument: string; quantity: string; rules: EligibilityRules; lock: Lock | null;
}
export interface StablecoinHolding { bank: Party; owner: Party; regulator: Party; currency: string; amount: string; lock: Lock | null }
export interface InvestorCredential {
  verifier: Party; investor: Party; relyingParties: Party[]; jurisdiction: string; accredited: boolean; expiresAt: string;
}
export interface ComplianceAttestation {
  verifier: Party; settlementId: string; seller: Party; buyer: Party; agent: Party; regulator: Party; approved: boolean; note: string;
}
export interface CustodyAgreement { client: Party; custodian: Party; regulator: Party; instrument: string; perTradeLimit: string }
export interface RedemptionClaim { issuer: Party; holder: Party; regulator: Party; instrument: string; quantity: string }
export interface Terms {
  settlementId: string; seller: Party; buyer: Party; agent: Party; verifier: Party; regulator: Party; issuer: Party;
  instrument: string; quantity: string; bank: Party; currency: string; unitPrice: string; settleBy: string;
}

export interface Templates {
  InvestorCredential: InvestorCredential;
  ComplianceAttestation: ComplianceAttestation;
  TokenizedAsset: TokenizedAsset;
  IssuanceOffer: { asset: TokenizedAsset };
  RedemptionClaim: RedemptionClaim;
  StablecoinHolding: StablecoinHolding;
  MintOffer: { cash: StablecoinHolding };
  CustodyAgreement: CustodyAgreement;
  CustodyOffer: { proposed: CustodyAgreement };
  TradeProposal: { terms: Terms; assetCid: string };
  SettlementInstruction: { terms: Terms; assetCid: string; cashCid: string };
  SettlementReceipt: { terms: Terms; settledAt: string };
}
export type TemplateName = keyof Templates;

const MODULES: Record<TemplateName, string> = {
  InvestorCredential: 'Compliance', ComplianceAttestation: 'Compliance',
  TokenizedAsset: 'Holding', IssuanceOffer: 'Holding', RedemptionClaim: 'Holding', StablecoinHolding: 'Holding', MintOffer: 'Holding',
  CustodyAgreement: 'Custody', CustodyOffer: 'Custody',
  TradeProposal: 'Settlement', SettlementInstruction: 'Settlement', SettlementReceipt: 'Settlement',
};

export const templateId = (name: TemplateName) => `#novation:Novation.${MODULES[name]}:${name}`;
export const templateName = (id: string) => id.split(':').at(-1) as TemplateName;

/** One contract, tagged with its template so TypeScript knows what is inside. */
export type Contract<T extends TemplateName = TemplateName> = { [K in T]: { id: string; template: K; data: Templates[K] } }[T];

export type LedgerEvent =
  | { kind: 'created'; contract: Contract }
  | { kind: 'exercised'; contractId: string; template: TemplateName; choice: string };

export interface Transaction { id: string; offset: number; at: string; events: LedgerEvent[] }

export const only = <T extends TemplateName>(contracts: Contract[], template: T) =>
  contracts.filter((c) => c.template === template) as Contract<T>[];
