import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import { ADMIN } from './auth';

interface NamedRow {
  id: number;
  name: string;
}

/** A name no other test uses, within the 15 characters a username may have. */
export function uniqueName(prefix: string): string {
  return `${prefix}${Date.now() % 10_000_000}`;
}

/**
 * Logs in through the API and leaves the session cookies in `request`. The auth
 * routes refuse a write without a known Origin, which only browsers send alone.
 */
export function apiLogin(request: APIRequestContext, username: string, password: string): Promise<APIResponse> {
  return request.post('/api/auth/login', {
    headers: { Origin: test.info().project.use.baseURL! },
    data: { username, password },
  });
}

/**
 * Admin calls through the API, to set up and clean up what a spec needs. Every API
 * write needs the double-submit CSRF header.
 */
export async function adminApi(request: APIRequestContext) {
  const loginResponse = await apiLogin(request, ADMIN.username, ADMIN.password);
  expect(loginResponse.ok()).toBeTruthy();
  const { cookies } = await request.storageState();
  const csrfToken = cookies.find((cookie) => cookie.name === 'csrf_token')?.value;
  expect(csrfToken).toBeTruthy();
  const headers = { 'X-CSRF-Token': csrfToken as string };

  async function dataOf<T>(response: APIResponse): Promise<T> {
    expect(response.ok(), `${response.url()} answered ${response.status()}`).toBeTruthy();
    return (await response.json()).data;
  }

  return {
    async roleId(name: string): Promise<number> {
      const roles = await dataOf<NamedRow[]>(await request.get('/api/roles'));
      const role = roles.find((candidate) => candidate.name === name);
      expect(role, `role ${name}`).toBeDefined();
      return role!.id;
    },
    /** A role with no permission at all. */
    async createRole(name: string): Promise<number> {
      return (await dataOf<NamedRow>(await request.post('/api/roles', { headers, data: { name } }))).id;
    },
    async deleteRole(id: number): Promise<void> {
      expect((await request.delete(`/api/roles/${id}`, { headers })).ok()).toBeTruthy();
    },
    async createUser(username: string, password: string, roleId: number): Promise<number> {
      const data = { username, password, role_id: roleId };
      return (await dataOf<{ id: number }>(await request.post('/api/users', { headers, data }))).id;
    },
    async deleteUser(id: number): Promise<void> {
      expect((await request.delete(`/api/users/${id}`, { headers })).ok()).toBeTruthy();
    },
    /** Deletes the user if it is still there. */
    async deleteUserNamed(username: string): Promise<void> {
      const users = await dataOf<{ id: number; username: string }[]>(await request.get('/api/users'));
      const user = users.find((candidate) => candidate.username === username);
      if (user) await this.deleteUser(user.id);
    },
    async updateSettings(settings: Record<string, string>): Promise<void> {
      expect((await request.put('/api/settings', { headers, data: settings })).ok()).toBeTruthy();
    },
    async resetSettings(): Promise<void> {
      expect((await request.post('/api/settings/reset', { headers })).ok()).toBeTruthy();
    },
  };
}
