import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { View } from './App';
import { format, multiply, sum } from './decimal';
import { only, ROLES, type Contract, type Lock, type Role, type TemplateName, type Terms } from './model';
import { createdIn, reconcile } from './reconcile';
import { CURRENCY } from './workflow';

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const past = (iso: string) => Date.parse(iso) <= Date.now();

function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="panel"><h2>{title}</h2>{note && <p className="note">{note}</p>}{children}</section>;
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return <div className="scroll"><table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}

/** A small form that reads its fields by name and clears itself once the ledger accepts. */
function Form({ label, busy, onSubmit, children }: { label: string; busy: boolean; onSubmit: (f: (name: string) => string) => Promise<boolean>; children: ReactNode }) {
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (await onSubmit((name) => String(data.get(name) ?? '').trim())) form.reset();
  };
  return <form onSubmit={(e) => void submit(e)}>{children}<button className="primary" disabled={busy}>{label}</button></form>;
}
const Field = ({ label, ...input }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) => <label>{label}<input required autoComplete="off" {...input} /></label>;
const Amount = (props: { label: string; name: string; defaultValue?: string }) => <Field inputMode="decimal" pattern="\d+(\.\d{1,4})?" title="A number with up to 4 decimal places" {...props} />;
const Pick = ({ label, name, options }: { label: string; name: string; options: readonly string[] }) => (
  <label>{label}<select name={name}>{options.map((o) => <option key={o}>{o}</option>)}</select></label>
);

const LockState = ({ lock }: { lock: Lock | null }) => (lock
  ? <span className="tag held">{past(lock.expiresAt) ? 'Lock ran out' : `Set aside for ${lock.settlementId}`}</span>
  : <span className="tag">Free</span>);

/** What this party can start: offers to make and offers to answer. */
export function Requests({ flow, role, contracts, run, busy }: View) {
  const me = flow.parties[role];
  const issuances = only(contracts, 'IssuanceOffer');
  const mints = only(contracts, 'MintOffer');
  const instruments = [...new Set(only(contracts, 'TokenizedAsset').filter((c) => c.data.owner === me && !c.data.lock).map((c) => c.data.instrument))];
  return (
    <>
      {role === 'Seller' && instruments.length > 0 && (
        <Panel title="Offer bonds for sale" note="The bonds are set aside first, so the buyer knows the offer is backed.">
          <Form label="Offer to buyer" busy={busy} onSubmit={(f) => run('Offer sent. Switch to the buyer to accept it.', () => flow.propose({ instrument: f('instrument'), quantity: f('quantity'), unitPrice: f('price'), minutes: Number(f('minutes')) }))}>
            <Pick label="Bond" name="instrument" options={instruments} />
            <Amount label="Quantity" name="quantity" defaultValue="100" />
            <Amount label={`Price each (${CURRENCY})`} name="price" defaultValue="99.75" />
            <Field label="Minutes to settle" name="minutes" type="number" min="1" max="1440" defaultValue="30" />
          </Form>
        </Panel>
      )}
      {role === 'Issuer' && (
        <Panel title="Issue bonds" note="The investor has to accept, and needs a valid credential to do it.">
          <Form label="Offer to investor" busy={busy} onSubmit={(f) => run('Offered. The investor can accept it now.', () => flow.offerIssuance(f('investor') as Role, f('instrument'), f('quantity')))}>
            <Pick label="Investor" name="investor" options={['Seller', 'Buyer']} />
            <Field label="Bond" name="instrument" defaultValue="UST-10Y" maxLength={20} />
            <Amount label="Quantity" name="quantity" defaultValue="250" />
          </Form>
        </Panel>
      )}
      {role === 'Bank' && (
        <Panel title="Issue simulated cash">
          <Form label="Offer cash" busy={busy} onSubmit={(f) => run('Offered. The recipient can accept it now.', () => flow.offerMint(f('owner') as Role, f('amount')))}>
            <Pick label="Recipient" name="owner" options={['Buyer', 'Seller', 'Issuer']} />
            <Amount label={`Amount (${CURRENCY})`} name="amount" defaultValue="25000" />
          </Form>
        </Panel>
      )}
      {issuances.length + mints.length > 0 && (
        <Panel title="Waiting to be accepted">
          <Table head={['What', 'For', '']}>
            {issuances.map((c) => (
              <tr key={c.id}><td>{format(c.data.asset.quantity)} {c.data.asset.instrument}</td><td>{flow.roleOf(c.data.asset.owner)}</td>
                <td className="actions">{c.data.asset.owner === me && <button disabled={busy} onClick={() => void run('Bonds received.', () => flow.acceptIssuance(role, c))}>Accept</button>}</td></tr>
            ))}
            {mints.map((c) => (
              <tr key={c.id}><td>{format(c.data.cash.amount)} {c.data.cash.currency}</td><td>{flow.roleOf(c.data.cash.owner)}</td>
                <td className="actions">{c.data.cash.owner === me && <button disabled={busy} onClick={() => void run('Cash received.', () => flow.acceptMint(role, c))}>Accept</button>}</td></tr>
            ))}
          </Table>
        </Panel>
      )}
    </>
  );
}

const STAGES = ['Offered', 'Matched', 'Cleared', 'Settled'];
function Stage({ at, refused }: { at: number; refused?: boolean }) {
  return <ol className="stage" aria-label={refused ? 'Refused by compliance' : STAGES[at]}>{STAGES.map((s, i) => <li key={s} className={i <= at ? 'done' : refused && i === 2 ? 'refused' : ''}>{refused && i === 2 ? 'Refused' : s}</li>)}</ol>;
}

export function Trades({ flow, role, contracts, run, busy }: View) {
  const attestations = only(contracts, 'ComplianceAttestation');
  const row = (terms: Terms, stage: number, actions: ReactNode, refused = false) => (
    <article key={terms.settlementId} className="trade">
      <div><b>{format(terms.quantity)} {terms.instrument}</b> at {format(terms.unitPrice)}<span className="total">{format(multiply(terms.quantity, terms.unitPrice))} {terms.currency}</span></div>
      <p className="note">{terms.settlementId}{stage < 3 && <span className={past(terms.settleBy) ? 'late' : ''}>{past(terms.settleBy) ? 'Deadline passed' : `Settle by ${time(terms.settleBy)}`}</span>}</p>
      <Stage at={stage} refused={refused} />
      {actions && <div className="actions">{actions}</div>}
    </article>
  );
  const button = (label: string, done: string, action: () => Promise<unknown>, primary = false) => (
    <button key={label} className={primary ? 'primary' : ''} disabled={busy} onClick={() => void run(done, action)}>{label}</button>
  );
  const proposals = only(contracts, 'TradeProposal').map((c) => row(c.data.terms, 0,
    role === 'Buyer' ? <>{button('Lock cash and accept', 'Matched. The verifier signs off next.', () => flow.acceptProposal(c), true)}{button('Reject', 'Offer rejected.', () => flow.rejectProposal(c))}</>
      : role === 'Seller' ? button('Withdraw', 'Offer withdrawn. The bonds are free once their lock runs out.', () => flow.withdrawProposal(c)) : null));
  const instructions = only(contracts, 'SettlementInstruction').map((c) => {
    const signed = attestations.filter((a) => a.data.settlementId === c.data.terms.settlementId);
    const refused = signed.some((a) => !a.data.approved);
    return row(c.data.terms, signed.length && !refused ? 2 : 1,
      role === 'Verifier' && !signed.length ? <>{button('Approve', 'Signed off. The agent can settle it.', () => flow.attest(c.data.terms, true), true)}{button('Refuse', 'Refused. This trade can only be cancelled now.', () => flow.attest(c.data.terms, false))}</>
        : role === 'Agent' ? <>{button('Settle', 'Settled. Both legs moved in one transaction.', () => flow.settle(c), true)}{button('Cancel', 'Cancelled. Both sides have their holdings back.', () => flow.cancel(c))}</> : null, refused);
  });
  const receipts = only(contracts, 'SettlementReceipt').sort((a, b) => b.data.settledAt.localeCompare(a.data.settledAt)).map((c) => row(c.data.terms, 3, null));
  const all = [...proposals, ...instructions, ...receipts];
  return <Panel title="Trades">{all.length ? <div className="trades">{all}</div> : <p className="quiet">No trades this party is allowed to see.</p>}</Panel>;
}

export function Holdings({ flow, role, contracts, run, busy }: View) {
  const me = flow.parties[role];
  const assets = only(contracts, 'TokenizedAsset');
  const cash = only(contracts, 'StablecoinHolding');
  const claims = only(contracts, 'RedemptionClaim');
  if (!assets.length && !cash.length && !claims.length) return <Panel title="Holdings"><p className="quiet">No holdings this party is allowed to see.</p></Panel>;
  const line = (c: Contract<'TokenizedAsset'> | Contract<'StablecoinHolding'>, amount: string, unit: string) => (
    <tr key={c.id}>
      <td className="num">{format(amount)}</td><td>{unit}</td><td>{flow.roleOf(c.data.owner)}</td><td><LockState lock={c.data.lock} /></td>
      <td className="actions">
        {c.data.owner === me && c.data.lock && past(c.data.lock.expiresAt) && <button disabled={busy} onClick={() => void run('Released.', () => flow.release(role, c))}>Release</button>}
        {c.data.owner === me && !c.data.lock && c.template === 'TokenizedAsset' && <button disabled={busy} onClick={() => void run('Redeemed. The issuer owes you the payment.', () => flow.redeem(role, c))}>Redeem</button>}
      </td>
    </tr>
  );
  return (
    <Panel title="Holdings">
      <Table head={['Amount', 'Of', 'Owner', 'State', '']}>
        {assets.map((c) => line(c, c.data.quantity, c.data.instrument))}
        {cash.map((c) => line(c, c.data.amount, c.data.currency))}
      </Table>
      {claims.map((c) => (
        <div key={c.id} className="claim">
          <p>{flow.roleOf(c.data.holder)} is owed payment for {format(c.data.quantity)} {c.data.instrument}, redeemed.</p>
          {role === 'Issuer' && <Form label="Pay" busy={busy} onSubmit={(f) => run('Paid.', () => flow.payRedemption(c, f('price')))}><Amount label={`Price each (${CURRENCY})`} name="price" defaultValue="100" /></Form>}
        </div>
      ))}
    </Panel>
  );
}

export function Credentials({ flow, role, contracts, run, busy }: View) {
  const credentials = only(contracts, 'InvestorCredential');
  if (role !== 'Verifier' && !credentials.length) return null;
  return (
    <Panel title="Investor credentials" note="Only the outcome of the checks is on the ledger. The documents never are.">
      {credentials.length > 0 && (
        <Table head={['Investor', 'Based in', 'Accredited', 'Expires', '']}>
          {credentials.map((c) => (
            <tr key={c.id}><td>{flow.roleOf(c.data.investor)}</td><td>{c.data.jurisdiction}</td><td>{c.data.accredited ? 'Yes' : 'No'}</td><td>{day(c.data.expiresAt)}</td>
              <td className="actions">{role === 'Verifier' && <button disabled={busy} onClick={() => void run('Revoked. Trades that need it can\'t settle.', () => flow.revokeCredential(c))}>Revoke</button>}</td></tr>
          ))}
        </Table>
      )}
      {role === 'Verifier' && (
        <Form label="Issue credential" busy={busy} onSubmit={(f) => run('Credential issued.', () => flow.issueCredential(f('investor') as Role, f('jurisdiction').toUpperCase(), f('accredited') === 'Yes'))}>
          <Pick label="Investor" name="investor" options={['Buyer', 'Seller']} />
          <Field label="Based in" name="jurisdiction" defaultValue="US" pattern="[A-Za-z]{2}" title="A two-letter country code" />
          <Pick label="Accredited" name="accredited" options={['Yes', 'No']} />
        </Form>
      )}
    </Panel>
  );
}

export function Custody({ flow, contracts }: View) {
  const agreements = only(contracts, 'CustodyAgreement');
  if (!agreements.length) return null;
  return (
    <Panel title="Custody" note="The custodian can set bonds aside for a trade up to the limit. It can never transfer them.">
      <Table head={['Client', 'Custodian', 'Bond', 'Limit per trade']}>
        {agreements.map((c) => <tr key={c.id}><td>{flow.roleOf(c.data.client)}</td><td>{flow.roleOf(c.data.custodian)}</td><td>{c.data.instrument}</td><td className="num">{format(c.data.perTradeLimit)}</td></tr>)}
      </Table>
    </Panel>
  );
}

export function Reconciliation({ transactions }: View) {
  const rows = reconcile(transactions);
  if (!rows.length) return null;
  const breaks = rows.filter((r) => !r.assetDelivered || !r.cashPaid).length;
  const leg = (ok: boolean) => <span className={`tag ${ok ? 'good' : 'bad'}`}>{ok ? 'Moved' : 'Missing'}</span>;
  return (
    <Panel title="Reconciliation" note={`${rows.length} settled, ${breaks ? `${breaks} with a break` : 'no breaks'}. ${format(sum(rows.map((r) => r.total)))} ${CURRENCY} paid in all. Each receipt is checked against what moved in its own transaction.`}>
      <Table head={['Trade', 'Settled', 'Bonds', 'Cash', 'Total']}>
        {rows.map((r) => <tr key={r.transactionId + r.terms.settlementId}><td>{r.terms.settlementId}</td><td>{time(r.at)}</td><td>{leg(r.assetDelivered)}</td><td>{leg(r.cashPaid)}</td><td className="num">{format(r.total)}</td></tr>)}
      </Table>
    </Panel>
  );
}

const COLUMNS: [string, TemplateName][] = [['Bonds', 'TokenizedAsset'], ['Cash', 'StablecoinHolding'], ['Receipt', 'SettlementReceipt']];

/** Asks the ledger, as every party in turn, what it was shown of the latest settlement this party knows about. */
export function Visibility({ flow, transactions }: View) {
  const latest = transactions.find((t) => createdIn(t, 'SettlementReceipt').length);
  const [seen, setSeen] = useState<{ id: string; rows: [Role, boolean[]][] } | null>(null);
  const id = latest?.id;
  useEffect(() => {
    if (!id) return;
    let live = true;
    void Promise.all(ROLES.map(async (role): Promise<[Role, boolean[]]> => {
      const shown = (await flow.transactions(role)).find((t) => t.id === id);
      return [role, COLUMNS.map(([, template]) => !!shown && createdIn(shown, template).length > 0)];
    })).then((rows) => { if (live) setSeen({ id, rows }); }, () => undefined);
    return () => { live = false; };
  }, [flow, id]);
  if (!id) return null;
  return (
    <Panel title="Who saw the last settlement" note="One transaction, asked for as each party. The ledger decides what comes back, not this page.">
      {seen?.id === id ? (
        <Table head={['Party', ...COLUMNS.map(([name]) => name)]}>
          {seen.rows.map(([role, cells]) => <tr key={role}><td>{role}</td>{cells.map((yes, i) => <td key={i}><span className={`tag ${yes ? 'good' : ''}`}>{yes ? 'Seen' : 'Hidden'}</span></td>)}</tr>)}
        </Table>
      ) : <p className="quiet">Asking the ledger</p>}
    </Panel>
  );
}

const words = (name: string) => name.replace(/^[A-Za-z]+_/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
const noun = (template: string) => template.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

export function Activity({ transactions }: View) {
  const [all, setAll] = useState(false);
  const shown = all ? transactions : transactions.slice(0, 8);
  return (
    <Panel title="Activity" note="Only the parts of each transaction this party was shown.">
      {transactions.length === 0 && <p className="quiet">Nothing. This party has been shown no transactions.</p>}
      <ul className="activity">
        {shown.map((t) => (
          <li key={t.id}><time dateTime={t.at}>{time(t.at)}</time>
            <span>{t.events.map((e) => (e.kind === 'created' ? `${noun(e.contract.template)} created` : `${noun(e.template)}: ${words(e.choice)}`)).join(', ')}</span></li>
        ))}
      </ul>
      {transactions.length > 8 && <button onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${transactions.length}`}</button>}
    </Panel>
  );
}
