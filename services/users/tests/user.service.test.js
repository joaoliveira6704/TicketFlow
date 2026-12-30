// Unit tests for the user service rules. The model is mocked: no database needed.
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const userModel = {
  findById: jest.fn(),
  list: jest.fn(),
  update: jest.fn(),
  toPublicUser: ({ passwordHash, ...rest }) => rest,
};
jest.unstable_mockModule('../src/models/user.model.js', () => userModel);

const userService = await import('../src/services/user.service.js');
const { hashPassword, checkPassword } = await import('../src/services/auth.service.js');

const ADMIN = { id: 'a0000000-0000-4000-8000-000000000001', role: 'admin' };
const CUSTOMER = { id: 'c0000000-0000-4000-8000-000000000001', role: 'customer' };
const target = { id: CUSTOMER.id, email: 'c@example.com', name: 'C', role: 'customer', active: true, passwordHash: 'x' };

beforeEach(() => {
  jest.clearAllMocks();
  userModel.findById.mockResolvedValue(target);
  userModel.update.mockImplementation(async (id, changes) => ({ ...target, ...changes }));
});

describe('admin-only operations', () => {
  test.each([
    ['listUsers', () => userService.listUsers({ limit: 20, offset: 0 }, CUSTOMER)],
    ['getUser', () => userService.getUser(target.id, CUSTOMER)],
    ['changeRole', () => userService.changeRole(target.id, 'admin', { ...CUSTOMER, role: 'organizer' })],
    ['changeStatus', () => userService.changeStatus(target.id, false, CUSTOMER)],
  ])('%s is forbidden for non-admins', async (_, call) => {
    await expect(call()).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(userModel.update).not.toHaveBeenCalled();
  });

  test('an admin cannot change their own role or status', async () => {
    await expect(userService.changeRole(ADMIN.id, 'customer', ADMIN))
      .rejects.toMatchObject({ status: 403, code: 'CANNOT_MODIFY_SELF' });
    await expect(userService.changeStatus(ADMIN.id, false, ADMIN))
      .rejects.toMatchObject({ status: 403, code: 'CANNOT_MODIFY_SELF' });
    expect(userModel.update).not.toHaveBeenCalled();
  });

  test('changing an unknown user gives 404 USER_NOT_FOUND', async () => {
    userModel.findById.mockResolvedValue(null);
    await expect(userService.changeRole(target.id, 'organizer', ADMIN))
      .rejects.toMatchObject({ status: 404, code: 'USER_NOT_FOUND' });
  });

  test('an admin promotes a customer to organizer', async () => {
    const user = await userService.changeRole(target.id, 'organizer', ADMIN);
    expect(userModel.update).toHaveBeenCalledWith(target.id, { role: 'organizer' });
    expect(user.role).toBe('organizer');
    expect(user).not.toHaveProperty('passwordHash');
  });
});

describe('own account', () => {
  test('a deactivated user cannot read their profile', async () => {
    userModel.findById.mockResolvedValue({ ...target, active: false });
    await expect(userService.getMe(CUSTOMER)).rejects.toMatchObject({ status: 401 });
  });

  test('changing the password checks the current one and stores a new hash', async () => {
    userModel.findById.mockResolvedValue({ ...target, passwordHash: await hashPassword('OldPassword1') });

    await expect(userService.changeMyPassword(CUSTOMER, { currentPassword: 'wrong', newPassword: 'NewPassword1' }))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(userModel.update).not.toHaveBeenCalled();

    await userService.changeMyPassword(CUSTOMER, { currentPassword: 'OldPassword1', newPassword: 'NewPassword1' });
    const { passwordHash } = userModel.update.mock.calls[0][1];
    expect(await checkPassword('NewPassword1', passwordHash)).toBe(true);
  });
});
