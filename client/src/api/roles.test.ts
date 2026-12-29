import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import apiClient from './core';
import { rolesApi } from './roles';

vi.mock('./core', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const role = {
  id: 3,
  name: 'custom_role',
  description: null,
  is_system: false,
  created_at: '2026-01-01T00:00:00Z',
  permissions: [],
};

describe('rolesApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('unwraps the roles from the API response', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ success: true, data: [role] });

    await expect(rolesApi.getAll()).resolves.toEqual([role]);
    expect(apiClient.get).toHaveBeenCalledWith('/roles');
  });

  it('sends the permission ids and unwraps the updated role', async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ success: true, data: role });

    await expect(rolesApi.setPermissions(3, [1, 2])).resolves.toEqual(role);
    expect(apiClient.put).toHaveBeenCalledWith('/roles/3/permissions', { permission_ids: [1, 2] });
  });

  it.each([
    { case: 'has no data', response: { success: true } },
    { case: 'does not match the schema', response: { success: true, data: [{ id: 'x' }] } },
  ])('rejects a response that $case', async ({ response }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(apiClient.get).mockResolvedValue(response);

    await expect(rolesApi.getAll()).rejects.toThrow('Invalid data received from server (GET /roles)');
  });
});
