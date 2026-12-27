/** "12.5" is 1250, "1,500" is 150000. No floating point. Text that is not an amount is returned unchanged, to be refused. */
export function toCents(amount: string): number | string {
  // Commas are accepted only between groups of three digits, so that "1,50" is never guessed.
  const match = /^(-?)(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) return amount;
  const [, sign, whole, fraction = ''] = match;
  const cents = Number(whole!.replaceAll(',', '')) * 100 + Number(fraction.padEnd(2, '0'));
  // A very long amount would become Infinity, which JSON sends as null: the answer would be silently dropped.
  if (!Number.isSafeInteger(cents)) return amount;
  return sign ? -cents : cents;
}

/** 1250 is "12.50". */
export const fromCents = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
