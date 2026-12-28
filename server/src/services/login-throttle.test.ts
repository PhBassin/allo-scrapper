import { vi } from 'vitest';
import { FakeThrottleRedis, describeLoginThrottle } from '../test-utils/login-throttle.js';

let redis: { runScript: FakeThrottleRedis['runScript'] };

vi.mock('./redis-client.js', () => ({ getRedisClient: () => redis }));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fake = new FakeThrottleRedis();
redis = fake;

describeLoginThrottle('fake Redis', (ms) => fake.elapse(ms));
