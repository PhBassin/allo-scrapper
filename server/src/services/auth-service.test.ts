import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthService } from './auth-service.js';
import * as userQueries from '../db/user-queries.js';
import * as roleQueries from '../db/role-queries.js';
import jwt from 'jsonwebtoken';
import * as passwordUtils from '../utils/password.js';
import * as refreshTokenRepo from '../repositories/refresh-token-repository.js';
import { type DB } from '../db/index.js';
import { validatePasswordStrength } from '../utils/security.js';
import { reserveLoginAttempt } from './login-throttle.js';
import { TooManyRequestsError } from '../utils/errors.js';

vi.mock('../db/user-queries.js');
vi.mock('../db/role-queries.js');
vi.mock('../utils/password.js');
vi.mock('jsonwebtoken');
vi.mock('../repositories/refresh-token-repository.js', () => ({
  revokeAllUserTokens: vi.fn(),
}));
vi.mock('./login-throttle.js', () => ({ reserveLoginAttempt: vi.fn() }));
vi.mock('../utils/security.js', () => ({
  validatePasswordStrength: vi.fn(() => null),
}));

describe('AuthService', () => {
  let authService: AuthService;
  const clientIp = '203.0.113.7';
  const succeeded = vi.fn();
  const tx = { query: vi.fn() };
  const mockDb = {
    transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as DB;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(validatePasswordStrength).mockReturnValue(null);
    vi.mocked(reserveLoginAttempt).mockResolvedValue({ succeeded });
    authService = new AuthService(mockDb);
    process.env.JWT_SECRET = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6';
  });

  describe('login', () => {
    it('should throw error if username or password missing', async () => {
      await expect(authService.login('', 'password', clientIp)).rejects.toThrow('Username and password are required');
      await expect(authService.login('user', '', clientIp)).rejects.toThrow('Username and password are required');
    });

    it('should throw error if user not found', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue(undefined);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(false);

      await expect(authService.login('unknown', 'password', clientIp)).rejects.toThrow('Invalid credentials');
    });

    it('should throw error if password does not match', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue({ id: 1, password_hash: 'hash' } as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(false);

      await expect(authService.login('user', 'wrong', clientIp)).rejects.toThrow('Invalid credentials');
    });

    it('does not apply the password policy to the password being checked', async () => {
      vi.mocked(validatePasswordStrength).mockReturnValue('Password must be at least 12 characters');
      const mockUser = { id: 1, username: 'user', role_id: 1, role_name: 'admin', is_system_role: true, password_hash: 'hash' };
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue(mockUser as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(true);
      vi.mocked(roleQueries.getPermissionNamesByRoleId).mockResolvedValue([] as any);

      const result = await authService.login('user', 'Old8ch!x', clientIp);

      expect(result.user.username).toBe('user');
      expect(validatePasswordStrength).not.toHaveBeenCalled();
    });

    it('should throw error if JWT_SECRET is missing', async () => {
      delete process.env.JWT_SECRET;
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue({ id: 1, password_hash: 'hash', role_id: 1 } as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(true);
      vi.mocked(roleQueries.getPermissionNamesByRoleId).mockResolvedValue(['users:read'] as any);

      await expect(authService.login('user', 'password', clientIp)).rejects.toThrow('JWT_SECRET environment variable is not set');
    });

    it('should return token and user on success', async () => {
      const mockUser = { id: 1, username: 'user', role_id: 1, role_name: 'admin', is_system_role: true, password_hash: 'hash' };
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue(mockUser as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(true);
      vi.mocked(roleQueries.getPermissionNamesByRoleId).mockResolvedValue(['users:read'] as any);
      vi.mocked(jwt.sign).mockReturnValue('mock-token' as any);

      const result = await authService.login('user', 'password', clientIp);

      expect(result.token).toBe('mock-token');
      expect(result.user.username).toBe('user');
      expect(result.user.permissions).toEqual(['users:read']);
    });
  });

  describe('login throttle', () => {
    it('tells the throttle about a success, not about a failure', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue({ id: 1, username: 'user', password_hash: 'hash' } as any);
      vi.mocked(roleQueries.getPermissionNamesByRoleId).mockResolvedValue([]);

      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(false);
      await expect(authService.login('user', 'wrong', clientIp)).rejects.toThrow('Invalid credentials');
      expect(reserveLoginAttempt).toHaveBeenCalledWith('user', clientIp);
      expect(succeeded).not.toHaveBeenCalled();

      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(true);
      await authService.login('user', 'password', clientIp);
      expect(succeeded).toHaveBeenCalledTimes(1);
    });

    it.each([['existing', { id: 1, password_hash: 'hash' }], ['unknown', undefined]])(
      'checks no password for an %s username once the throttle refuses',
      async (_label, user) => {
        vi.mocked(userQueries.getUserByUsername).mockResolvedValue(user as any);
        vi.mocked(reserveLoginAttempt).mockRejectedValue(new TooManyRequestsError('Too many', 60));

        await expect(authService.login('user', 'password', clientIp)).rejects.toThrow('Too many');
        expect(passwordUtils.comparePassword).not.toHaveBeenCalled();
      },
    );
  });

  describe('changePassword', () => {
    it('should throw error if currentPassword or newPassword missing', async () => {
      await expect(authService.changePassword('user', '', 'new')).rejects.toThrow('Current password and new password are required');
    });

    it('should throw error if password strength validation fails', async () => {
      const { validatePasswordStrength } = await import('../utils/security.js');
      vi.mocked(validatePasswordStrength).mockReturnValue('Weak password');
      
      await expect(authService.changePassword('user', 'old', 'weak')).rejects.toThrow('Weak password');
    });

    it('validates the new password against the username', async () => {
      const { validatePasswordStrength } = await import('../utils/security.js');
      vi.mocked(validatePasswordStrength).mockReturnValue('Password must not be the same as the username');

      await expect(authService.changePassword('cinemalover42', 'old', 'cinemalover42')).rejects.toThrow(
        'Password must not be the same as the username',
      );
      expect(validatePasswordStrength).toHaveBeenCalledWith('cinemalover42', 'cinemalover42');
      expect(passwordUtils.hashPassword).not.toHaveBeenCalled();
    });

    it('should throw error if user not found', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue(undefined);
      await expect(authService.changePassword('unknown', 'old', 'ValidPass123!')).rejects.toThrow('User not found');
    });

    it('should throw error if current password incorrect', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue({ id: 1, password_hash: 'hash' } as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(false);
      
      await expect(authService.changePassword('user', 'wrong', 'ValidPass123!')).rejects.toThrow('Current password is incorrect');
    });

    it('should update password and revoke every refresh token in one transaction on success', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue({ id: 1, username: 'user', password_hash: 'old-hash' } as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(true);
      vi.mocked(passwordUtils.hashPassword).mockResolvedValue('new-hash' as any);

      await authService.changePassword('user', 'old', 'ValidPass123!');

      expect(mockDb.transaction).toHaveBeenCalledTimes(1);
      expect(userQueries.updateUserPassword).toHaveBeenCalledWith(tx, 1, 'new-hash');
      expect(refreshTokenRepo.revokeAllUserTokens).toHaveBeenCalledWith(tx, 1);
    });

    it('should not revoke anything when the password is wrong', async () => {
      vi.mocked(userQueries.getUserByUsername).mockResolvedValue({ id: 1, username: 'user', password_hash: 'old-hash' } as any);
      vi.mocked(passwordUtils.comparePassword).mockResolvedValue(false);

      await expect(authService.changePassword('user', 'wrong', 'ValidPass123!')).rejects.toThrow();

      expect(mockDb.transaction).not.toHaveBeenCalled();
      expect(refreshTokenRepo.revokeAllUserTokens).not.toHaveBeenCalled();
    });
  });
});
