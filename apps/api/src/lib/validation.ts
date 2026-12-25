import { z } from 'zod';
import { normalizeIndianPhone } from './phone';

// Bolna custom_task uses Python "%(param)s" interpolation; unprovided optional fields can arrive
// as null, empty string, "None", "N/A", or literal "%(param)s".
const UNSET_PLACEHOLDER_RE = /^%\([a-zA-Z0-9_]+\)s$/;
const UNSET_LITERALS = new Set(['none', 'null', 'undefined', 'n/a', 'na']);

export function cleanOptionalToolValue(val: unknown): unknown {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (
      trimmed === '' ||
      UNSET_LITERALS.has(trimmed.toLowerCase()) ||
      UNSET_PLACEHOLDER_RE.test(trimmed)
    ) {
      return undefined;
    }
    return trimmed;
  }
  return val;
}

export function emptyToUndefined<T extends z.ZodTypeAny>(
  schema: T,
): z.ZodType<z.output<T>, z.ZodTypeDef, unknown> {
  return z.preprocess(cleanOptionalToolValue, schema);
}

export function optionalTextField(maxLength: number) {
  return emptyToUndefined(z.string().trim().max(maxLength).optional().default(''));
}

export const optionalIndianPhoneField = emptyToUndefined(z.string().trim().optional().default(''))
  .transform((val) => {
    if (val === '') return '';
    return normalizeIndianPhone(val);
  })
  .refine((val): val is string => val !== null, {
    message: 'Valid 10 digit Indian phone required when phone is provided',
  });
