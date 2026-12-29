// Unit tests for the auth service. The model is mocked: no database needed.
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import jwt from 'jsonwebtoken';

const userModel = {
  create: jest.fn(),
  findByEmail: jest.fn(),
  findById: jest.fn(),
  toPublicUser: ({ passwordHash, ...rest }) => rest,
};
jest.unstable_mockModule('../src/models/user.model.js', () => userModel);

const authService = await import('../src/services/auth.service.js');

const ID = '00000000-0000-4000-8000-0000000000aa';

async function makeUser(overrides = {}) {
  return {
    id: ID,
    email: 'ana@example.com',
    name: 'Ana',
    role: 'customer',
    active: true,
    passwordHash: await authService.hashPassword('Password123!'),
    ...overrides,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('register', () => {
  test('hashes the password and never returns the hash', async () => {
    userModel.create.mockImplementation(async (data) => ({ id: ID, role: 'customer', active: true, ...data }));

    const user = await authService.register({ email: 'ana@example.com', password: 'Password123!', name: 'Ana' });

    const saved = userModel.create.mock.calls[0][0];
    expect(saved.passwordHash).not.toBe('Password123!');
    expect(await authService.checkPassword('Password123!', saved.passwordHash)).toBe(true);
    expect(user).not.toHaveProperty('passwordHash');
    expect(user.role).toBe('customer');
  });

  test('a duplicate email becomes 409 EMAIL_TAKEN', async () => {
    userModel.create.mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' }));

    await expect(authService.register({ email: 'a@b.pt', password: 'Password123!', name: 'Ana' }))
      .rejects.toMatchObject({ status: 409, code: 'EMAIL_TAKEN' });
  });
});

describe('login', () => {
  test('returns a Bearer token with the user id as subject', async () => {
    userModel.findByEmail.mockResolvedValue(await makeUser());

    const result = await authService.login({ email: 'ana@example.com', password: 'Password123!' });

    expect(result.tokenType).toBe('Bearer');
    expect(result.expiresIn).toBe(3600);
    const payload = jwt.verify(result.token, process.env.JWT_SECRET);
    expect(payload).toMatchObject({ sub: ID, role: 'customer', email: 'ana@example.com', iss: 'ticketflow-users' });
    expect(result.user).not.toHaveProperty('passwordHash');
  });

  test('unknown email and wrong password give the same 401', async () => {
    userModel.findByEmail.mockResolvedValue(null);
    const unknown = authService.login({ email: 'x@example.com', password: 'Password123!' });
    await expect(unknown).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });

    userModel.findByEmail.mockResolvedValue(await makeUser());
    const wrong = authService.login({ email: 'ana@example.com', password: 'wrong-password' });
    await expect(wrong).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
  });

  test('a deactivated account gets 403 ACCOUNT_DISABLED only with the right password', async () => {
    userModel.findByEmail.mockResolvedValue(await makeUser({ active: false }));

    await expect(authService.login({ email: 'ana@example.com', password: 'Password123!' }))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_DISABLED' });
    await expect(authService.login({ email: 'ana@example.com', password: 'nope-nope' }))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
  });
});

describe('verify', () => {
  const tokenFor = (payload, options = {}) =>
    jwt.sign(payload, process.env.JWT_SECRET, { issuer: 'ticketflow-users', expiresIn: '1h', ...options });

  test('no Authorization header is anonymous', async () => {
    expect(await authService.verify(undefined)).toBeNull();
  });

  test('takes the role from the database, not from the token', async () => {
    userModel.findById.mockResolvedValue(await makeUser({ role: 'organizer' }));
    const token = tokenFor({ role: 'customer' }, { subject: ID });

    expect(await authService.verify(`Bearer ${token}`)).toEqual({ id: ID, role: 'organizer' });
  });

  test('rejects a deactivated or deleted user', async () => {
    const token = tokenFor({ role: 'customer' }, { subject: ID });

    userModel.findById.mockResolvedValue(await makeUser({ active: false }));
    await expect(authService.verify(`Bearer ${token}`)).rejects.toMatchObject({ status: 401 });

    userModel.findById.mockResolvedValue(null);
    await expect(authService.verify(`Bearer ${token}`)).rejects.toMatchObject({ status: 401 });
  });

  test('rejects expired, tampered, wrong-issuer and non-Bearer tokens', async () => {
    const expired = tokenFor({ role: 'customer' }, { subject: ID, expiresIn: -10 });
    await expect(authService.verify(`Bearer ${expired}`)).rejects.toMatchObject({ status: 401, code: 'TOKEN_EXPIRED' });

    const otherSecret = jwt.sign({ role: 'admin' }, 'another-secret', { subject: ID, issuer: 'ticketflow-users' });
    await expect(authService.verify(`Bearer ${otherSecret}`)).rejects.toMatchObject({ code: 'INVALID_TOKEN' });

    const otherIssuer = tokenFor({ role: 'admin' }, { subject: ID, issuer: 'someone-else' });
    await expect(authService.verify(`Bearer ${otherIssuer}`)).rejects.toMatchObject({ code: 'INVALID_TOKEN' });

    const unsigned = jwt.sign({ role: 'admin', sub: ID, iss: 'ticketflow-users' }, '', { algorithm: 'none' });
    await expect(authService.verify(`Bearer ${unsigned}`)).rejects.toMatchObject({ code: 'INVALID_TOKEN' });

    await expect(authService.verify('Basic abc')).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
    expect(userModel.findById).not.toHaveBeenCalled();
  });
});
