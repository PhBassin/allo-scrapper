import { describe, it, expect, vi } from 'vitest';
import { sweepOrphans } from './orphan-sweep.js';
import { logger } from '../utils/logger.js';
import type { DB } from '../db/index.js';

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('sweepOrphans', () => {
  it('logs a failed sweep instead of failing the request', async () => {
    const error = new Error('db down');
    const db = { query: vi.fn().mockRejectedValue(error) } as unknown as DB;

    await expect(sweepOrphans(db)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.any(String), { error });
  });
});
