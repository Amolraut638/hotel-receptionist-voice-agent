import { z } from 'zod';

export function emptyToUndefined<T extends z.ZodTypeAny>(
  schema: T,
): z.ZodType<z.output<T>, z.ZodTypeDef, unknown> {
  return z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    schema,
  );
}
