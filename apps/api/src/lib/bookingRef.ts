import crypto from 'node:crypto';

export interface BookingRefLookupVariants {
  exactCandidates: string[];
  compactCandidates: string[];
  rateLimitKey: string;
}

export function generateSixDigitBookingRef(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

export function compactBookingRef(input: string): string {
  return input
    .trim()
    .replace(/[\s-]+/g, '')
    .toUpperCase();
}

export function getBookingRefLookupVariants(input: string): BookingRefLookupVariants {
  const trimmedUpper = input.trim().toUpperCase();
  const compact = compactBookingRef(input);
  const exactSet = new Set<string>([trimmedUpper, compact]);
  const compactSet = new Set<string>([compact]);

  const strippedBk = compact.startsWith('BK') && compact.length - 2 >= 3 ? compact.slice(2) : null;

  if (strippedBk) {
    exactSet.add(strippedBk);
    exactSet.add(`BK-${strippedBk}`);
    compactSet.add(strippedBk);
  } else if (compact.length > 0) {
    exactSet.add(`BK-${compact}`);
    exactSet.add(`BK${compact}`);
    compactSet.add(`BK${compact}`);
  }

  return {
    exactCandidates: Array.from(exactSet),
    compactCandidates: Array.from(compactSet),
    rateLimitKey: strippedBk ?? compact,
  };
}
