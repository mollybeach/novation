// Ledger amounts are decimals with 10 places, sent as text. Doing the maths on whole numbers keeps every cent exact.
const PLACES = 10;
const ONE = 10n ** BigInt(PLACES);

export function toUnits(text: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,10}))?$/.exec(text.trim());
  if (!match) throw new Error(`"${text}" is not an amount`);
  const units = BigInt(match[2]!) * ONE + BigInt((match[3] ?? '').padEnd(PLACES, '0'));
  return match[1] ? -units : units;
}

export function fromUnits(units: bigint): string {
  const size = units < 0n ? -units : units;
  const fraction = (size % ONE).toString().padStart(PLACES, '0').replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${size / ONE}${fraction && `.${fraction}`}`;
}

/** Exact, or an error: a rounded total would never match what the contracts compute. */
export function multiply(a: string, b: string): string {
  const product = toUnits(a) * toUnits(b);
  if (product % ONE !== 0n) throw new Error('Quantity x price has too many decimal places');
  return fromUnits(product / ONE);
}

export const sameAmount = (a: string, b: string) => toUnits(a) === toUnits(b);
export const atLeast = (a: string, b: string) => toUnits(a) >= toUnits(b);
export const sum = (amounts: string[]) => fromUnits(amounts.reduce((total, a) => total + toUnits(a), 0n));

export function format(amount: string): string {
  const [whole = '0', fraction] = fromUnits(toUnits(amount)).split('.');
  return whole.replace(/\B(?=(\d{3})+$)/g, ',') + (fraction ? `.${fraction}` : '');
}
