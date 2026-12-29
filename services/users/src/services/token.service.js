// Signs and checks the access tokens (JWT, HS256, signed with JWT_SECRET).
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { unauthorized } from '../utils/errors.js';

const ISSUER = 'ticketflow-users';
const ALGORITHM = 'HS256';

/**
 * @param {{ id: string, role: string, email: string }} user
 * @returns {{ token: string, expiresIn: number }} expiresIn in seconds
 */
export function sign(user) {
  const token = jwt.sign({ role: user.role, email: user.email }, env.jwtSecret, {
    algorithm: ALGORITHM,
    subject: user.id,
    issuer: ISSUER,
    expiresIn: env.jwtExpiresIn,
  });
  const { iat, exp } = /** @type {{ iat: number, exp: number }} */ (jwt.decode(token));
  return { token, expiresIn: exp - iat };
}

/**
 * Checks signature, algorithm, issuer and expiry.
 * @returns {{ sub: string, role: string, email: string }}
 * @throws AppError 401 TOKEN_EXPIRED or INVALID_TOKEN
 */
export function verify(token) {
  try {
    // algorithms is fixed so a token signed with "none" or another algorithm is rejected
    const payload = jwt.verify(token, env.jwtSecret, { algorithms: [ALGORITHM], issuer: ISSUER });
    if (typeof payload === 'string' || !payload.sub) throw new Error('Token has no subject');
    return /** @type {any} */ (payload);
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw unauthorized('TOKEN_EXPIRED', 'Token has expired');
    throw unauthorized('INVALID_TOKEN', 'Token is invalid');
  }
}
