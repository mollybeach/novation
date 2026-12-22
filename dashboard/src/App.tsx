import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Credentials, Custody, Holdings, Reconciliation, Requests, Trades, Visibility } from './panels';
import { Ledger } from './ledger';
import { ROLES, type Contract, type Role, type Transaction } from './model';
import { Workflow } from './workflow';

const ledger = new Ledger('/ledger');
const REFRESH = 5_000;

const ABOUT: Record<Role, string> = {
  Issuer: 'Issues the bonds and pays redemptions',
  Seller: 'Owns bonds and offers them for sale',
  Buyer: 'Pays for bonds with simulated cash',
  Agent: 'Settles matched trades, and can\'t change them',
  Verifier: 'Checks investors and signs off trades',
  Custodian: 'Safekeeps the bonds',
  Bank: 'Issues the simulated cash',
  Regulator: 'Watches holdings and trades, acts on nothing',
  Outsider: 'On the same ledger, in none of the trades',
};

/** Runs one ledger action at a time and reports how it went. */
export type Run = (done: string, action: () => Promise<unknown>) => Promise<boolean>;
export interface View { flow: Workflow; role: Role; contracts: Contract[]; transactions: Transaction[]; run: Run; busy: boolean }

type Status = 'connecting' | 'offline' | 'empty' | 'ready';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function App() {
  const [status, setStatus] = useState<Status>('connecting');
  const [flow, setFlow] = useState<Workflow | null>(null);
  const [role, setRole] = useState<Role>('Seller');
  const [seen, setSeen] = useState<{ role: Role; contracts: Contract[]; transactions: Transaction[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const current = useRef(role);
  current.current = role;

  const connect = useCallback(async () => {
    if (!(await ledger.ready())) { setStatus('offline'); return; }
    const found = await Workflow.find(ledger).catch(() => null);
    setFlow(found);
    setStatus(found ? 'ready' : 'empty');
  }, []);

  const load = useCallback(async (as: Role) => {
    if (!flow) return;
    const [contracts, transactions] = await Promise.all([flow.contracts(as), flow.transactions(as)]);
    if (current.current === as) setSeen({ role: as, contracts, transactions });
  }, [flow]);

  useEffect(() => { void connect(); }, [connect]);
  useEffect(() => {
    if (status !== 'offline') return;
    const timer = setInterval(() => void connect(), REFRESH);
    return () => clearInterval(timer);
  }, [status, connect]);
  useEffect(() => {
    if (!flow) return;
    const refresh = () => load(role).catch(() => { setStatus('offline'); setFlow(null); setSeen(null); });
    void refresh();
    const timer = setInterval(refresh, REFRESH);
    return () => clearInterval(timer);
  }, [flow, role, load]);

  const run: Run = async (done, action) => {
    setBusy(true);
    setNotice(null);
    let ok = true;
    try { await action(); setNotice({ ok, text: done }); } catch (e) { ok = false; setNotice({ ok, text: message(e) }); }
    await load(current.current).catch(() => undefined);
    setBusy(false);
    return ok;
  };

  const setUp = async () => {
    setBusy(true);
    setNotice(null);
    try { setFlow(await Workflow.setUp(ledger)); setStatus('ready'); } catch (e) { setNotice({ ok: false, text: message(e) }); }
    setBusy(false);
  };

  // Never show one party's data under another party's name while the next view loads.
  const view: View | null = flow && seen?.role === role ? { flow, role, contracts: seen.contracts, transactions: seen.transactions, run, busy } : null;

  return (
    <>
      <header className="top">
        <div className="brand"><h1>Novation</h1><p>Private, atomic settlement on Canton</p></div>
        <p className={`link ${status}`}>{{ connecting: 'Connecting', offline: 'Ledger offline', empty: 'Ledger connected', ready: 'Ledger connected' }[status]}</p>
      </header>

      {status === 'offline' && (
        <section className="start"><h2>No ledger yet</h2><p>Start the Canton sandbox with the command in the README. This page connects by itself once it is up.</p></section>
      )}
      {status === 'empty' && (
        <section className="start">
          <h2>Set up the demo market</h2>
          <p>Creates nine parties, 1,000 tokenized bonds for the seller and 500,000 in simulated cash for the buyer.</p>
          <button className="primary" disabled={busy} onClick={() => void setUp()}>{busy ? 'Setting up' : 'Set up'}</button>
        </section>
      )}

      {status === 'ready' && (
        <div className="desk">
          <nav aria-label="View as">
            <h2>View as</h2>
            {ROLES.map((r) => (
              <button key={r} aria-current={r === role} onClick={() => { setRole(r); setNotice(null); }}><b>{r}</b><span>{ABOUT[r]}</span></button>
            ))}
          </nav>
          <main aria-busy={!view}>
            {view ? (
              <>
                <Requests {...view} />
                <Trades {...view} />
                <Holdings {...view} />
                <Credentials {...view} />
                <Custody {...view} />
                <Reconciliation {...view} />
                <Visibility {...view} />
                <Activity {...view} />
              </>
            ) : <p className="quiet">Loading what the {role.toLowerCase()} can see</p>}
          </main>
        </div>
      )}
      <div className="notice" role="status">
        {notice && <p className={notice.ok ? 'good' : 'bad'}>{notice.text}<button aria-label="Dismiss" onClick={() => setNotice(null)}>×</button></p>}
      </div>
    </>
  );
}
