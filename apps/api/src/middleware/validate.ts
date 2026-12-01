import type { RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';
import { badRequest } from '../lib/errors.js';

interface Schemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

/** Validates untrusted input on the server. Parsed values land on req.valid; raw input is never trusted. */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (!result.success) {
        if (part === 'params') return next(badRequest('Invalid identifier in the URL.', result.error.flatten().fieldErrors));
        return next(badRequest('Please check the highlighted fields.', result.error.flatten().fieldErrors));
      }
      req.valid[part] = result.data;
    }
    next();
  };
}
