// Small helpers shared by controllers.
import { badRequest } from './errors.js';

/**
 * Validates `data` with a zod schema. Throws a 400 VALIDATION_ERROR listing every problem.
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} data
 * @returns {T}
 */
export function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw badRequest('VALIDATION_ERROR', message);
  }
  return result.data;
}

/**
 * The caller, as identified by the gateway (Traefik forwardAuth validates the JWT
 * and sets these headers). Missing headers mean an anonymous customer.
 * @param {import('express').Request} req
 */
export function currentUser(req) {
  return {
    id: req.get('X-User-Id') || undefined,
    role: req.get('X-User-Role') || 'customer',
  };
}
