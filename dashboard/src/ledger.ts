import { templateId, templateName, type Contract, type LedgerEvent, type Party, type TemplateName, type Templates, type Transaction } from './model';

const USER = 'novation-dashboard';
const PAGE = 100;

/** A refusal or failure, in the words the contract used. */
export class LedgerError extends Error {}

export function explain(body: string, status: number): string {
  try {
    const { cause } = JSON.parse(body) as { cause?: string };
    if (cause) return /AssertionFailed \(error category \d+\): (.+)$/s.exec(cause)?.[1] ?? cause;
  } catch { /* not JSON: use it as it is */ }
  return body.trim().slice(0, 300) || `The ledger answered with status ${status}`;
}

interface CreatedEvent { contractId: string; templateId: string; createArgument: unknown; packageName: string }
interface ExercisedEvent { contractId: string; templateId: string; choice: string; packageName: string }
type RawEvent = { CreatedEvent?: CreatedEvent; ExercisedEvent?: ExercisedEvent };
interface RawTransaction { updateId: string; offset: number; effectiveAt: string; events: RawEvent[] }

const contractOf = (e: CreatedEvent) => ({ id: e.contractId, template: templateName(e.templateId), data: e.createArgument }) as Contract;

function eventsOf(raw: RawEvent[]): LedgerEvent[] {
  return raw.flatMap((e): LedgerEvent[] => {
    if (e.CreatedEvent?.packageName === 'novation') return [{ kind: 'created', contract: contractOf(e.CreatedEvent) }];
    const x = e.ExercisedEvent;
    return x?.packageName === 'novation' ? [{ kind: 'exercised', contractId: x.contractId, template: templateName(x.templateId), choice: x.choice }] : [];
  });
}

/** Everything a party is entitled to see, and nothing else: the ledger does the filtering. */
const visibleTo = (party: Party) => ({
  filtersByParty: { [party]: { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] } },
  verbose: false,
});

/** The Canton JSON Ledger API, cut down to what the dashboard needs. */
export class Ledger {
  constructor(private readonly url: string) {}

  private async call<T>(path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.url}${path}`, body === undefined ? undefined : {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch {
      throw new LedgerError('Can\'t reach the ledger. Is the Canton sandbox running?');
    }
    const text = await response.text();
    if (!response.ok) throw new LedgerError(explain(text, response.status));
    return JSON.parse(text) as T;
  }

  async ready(): Promise<boolean> {
    try { return (await this.call<{ packageIds: string[] }>('/v2/packages')).packageIds.length > 0; } catch { return false; }
  }

  async parties(): Promise<Party[]> {
    const all: Party[] = [];
    let token = '';
    do {
      const page = await this.call<{ partyDetails: { party: Party }[]; nextPageToken?: string }>(`/v2/parties?pageToken=${encodeURIComponent(token)}`);
      all.push(...page.partyDetails.map((p) => p.party));
      token = page.nextPageToken ?? '';
    } while (token);
    return all;
  }

  async allocateParty(hint: string): Promise<Party> {
    const made = await this.call<{ partyDetails: { party: Party } }>('/v2/parties', { partyIdHint: hint, identityProviderId: '' });
    return made.partyDetails.party;
  }

  private async submit(actAs: Party, command: unknown): Promise<Contract[]> {
    const { transaction } = await this.call<{ transaction: RawTransaction }>('/v2/commands/submit-and-wait-for-transaction', {
      commands: { commandId: crypto.randomUUID(), userId: USER, actAs: [actAs], readAs: [], commands: [command] },
    });
    return eventsOf(transaction.events).flatMap((e) => (e.kind === 'created' ? [e.contract] : []));
  }

  async create<T extends TemplateName>(actAs: Party, template: T, data: Templates[T]): Promise<string> {
    const [made] = await this.submit(actAs, { CreateCommand: { templateId: templateId(template), createArguments: data } });
    if (!made) throw new LedgerError(`${template} was not created`);
    return made.id;
  }

  /** Runs a choice and returns the contracts it created that this party can see. */
  exercise(actAs: Party, template: TemplateName, contractId: string, choice: string, argument: object = {}): Promise<Contract[]> {
    return this.submit(actAs, { ExerciseCommand: { templateId: templateId(template), contractId, choice, choiceArgument: argument } });
  }

  async contracts(party: Party): Promise<Contract[]> {
    const all: Contract[] = [];
    let page: { activeAtOffset?: number; pageToken?: string } = {};
    do {
      const got = await this.call<{
        activeAtOffset: number; nextPageToken?: string;
        activeContracts: { contractEntry: { JsActiveContract?: { createdEvent: CreatedEvent } } }[];
      }>('/v2/state/active-contracts-page', { eventFormat: visibleTo(party), maxPageSize: PAGE, ...page });
      for (const { contractEntry } of got.activeContracts) {
        const event = contractEntry.JsActiveContract?.createdEvent;
        if (event?.packageName === 'novation') all.push(contractOf(event));
      }
      page = { activeAtOffset: got.activeAtOffset, pageToken: got.nextPageToken };
    } while (page.pageToken);
    return all;
  }

  /** Every transaction this party witnessed, newest first, with only the parts it was shown. */
  async transactions(party: Party): Promise<Transaction[]> {
    const { offset } = await this.call<{ offset: number }>('/v2/state/ledger-end');
    const all: Transaction[] = [];
    let pageToken: string | undefined;
    do {
      const got = await this.call<{ nextPageToken?: string; updates?: { update: { Transaction?: { value: RawTransaction } } }[] }>('/v2/updates/get-updates-page', {
        endOffsetInclusive: offset, maxPageSize: PAGE, descendingOrder: true, pageToken,
        updateFormat: { includeTransactions: { eventFormat: visibleTo(party), transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS' } },
      });
      for (const { update } of got.updates ?? []) {
        const t = update.Transaction?.value;
        if (!t) continue;
        const events = eventsOf(t.events);
        if (events.length) all.push({ id: t.updateId, offset: t.offset, at: t.effectiveAt, events });
      }
      pageToken = got.nextPageToken || undefined;
    } while (pageToken);
    return all;
  }
}
