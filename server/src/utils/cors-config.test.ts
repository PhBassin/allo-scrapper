import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CorsOptions } from 'cors';
import { getCorsOptions, getAuthCorsDelegate, CorsRejectedError, CORS_REJECTED_MESSAGE } from './cors-config';
import { logger } from './logger.js';

vi.mock('./logger.js', () => ({ logger: { warn: vi.fn() } }));

describe('getCorsOptions', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should allow requests from allowed origins defined in environment variable', () => {
    process.env.ALLOWED_ORIGINS = 'http://example.com,http://test.com';
    const options = getCorsOptions();

    const originCheck = options.origin;
    const callback = vi.fn();

    if (typeof originCheck === 'function') {
      // @ts-ignore - CORS types might mismatch slightly with test mocks
      originCheck('http://example.com', callback);
      expect(callback).toHaveBeenCalledWith(null, true);

      // @ts-ignore
      originCheck('http://test.com', callback);
      expect(callback).toHaveBeenCalledWith(null, true);
    } else {
        throw new Error('origin should be a function');
    }
  });

  it('should block requests from disallowed origins', () => {
    process.env.ALLOWED_ORIGINS = 'http://example.com';
    const options = getCorsOptions();

    const originCheck = options.origin;
    const callback = vi.fn();

    if (typeof originCheck === 'function') {
      // @ts-ignore
      originCheck('http://hacker.com', callback);
      // Expect an error as the first argument
      expect(callback).toHaveBeenCalledWith(expect.any(Error));
    }
  });

  it('should allow requests with no origin (like mobile apps or curl)', () => {
    process.env.ALLOWED_ORIGINS = 'http://example.com';
    const options = getCorsOptions();

    const originCheck = options.origin;
    const callback = vi.fn();

    if (typeof originCheck === 'function') {
      // @ts-ignore
      originCheck(undefined, callback);
      expect(callback).toHaveBeenCalledWith(null, true);
    }
  });

  it('should default to localhost:5173 if ALLOWED_ORIGINS is not set', () => {
    delete process.env.ALLOWED_ORIGINS;
    const options = getCorsOptions();

    const originCheck = options.origin;
    const callback = vi.fn();

    if (typeof originCheck === 'function') {
      // @ts-ignore
      originCheck('http://localhost:5173', callback);
      expect(callback).toHaveBeenCalledWith(null, true);
    }
  });

  it('should include blocked origin and allowed origins in error message', () => {
    process.env.ALLOWED_ORIGINS = 'http://example.com,http://test.com';
    const options = getCorsOptions();

    const originCheck = options.origin;
    const callback = vi.fn();

    if (typeof originCheck === 'function') {
      // @ts-ignore
      originCheck('http://blocked-site.com', callback);
      
      const error = callback.mock.calls[0][0];
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('http://blocked-site.com');
      expect(error.message).toContain('ALLOWED_ORIGINS');
      expect(error.message).toContain('http://example.com,http://test.com');
    }
  });
});

describe('getAuthCorsDelegate (strict mode of the auth routes)', () => {
  const originalEnv = process.env;
  const allowed = 'http://example.com';

  beforeEach(() => {
    process.env = { ...originalEnv, ALLOWED_ORIGINS: `${allowed},http://test.com` };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  // Runs the delegate the way the cors middleware does, on a bare request
  const decide = (method: string | undefined, headers: Record<string, string>) =>
    new Promise<{ err: Error | null; options?: CorsOptions }>((resolve) => {
      getAuthCorsDelegate()({ method, headers }, (err, options) => resolve({ err, options }));
    });

  const expectAllowed = async (method: string | undefined, headers: Record<string, string>) => {
    const { err, options } = await decide(method, headers);
    expect(err).toBeNull();
    expect(options?.origin).toBe(true);
    expect(options?.credentials).toBe(true);
  };

  const expectRejected = async (method: string | undefined, headers: Record<string, string>) => {
    const { err, options } = await decide(method, headers);
    expect(err).toBeInstanceOf(CorsRejectedError);
    expect(options).toBeUndefined();
  };

  const anyMethod = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];
  const unsafeMethods = ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

  describe('Origin in ALLOWED_ORIGINS', () => {
    it.each(anyMethod)('allows %s whatever Sec-Fetch-Site says', async (method) => {
      await expectAllowed(method, { origin: allowed });
      await expectAllowed(method, { origin: 'http://test.com', 'sec-fetch-site': 'cross-site' });
      await expectAllowed(method, { origin: allowed, 'sec-fetch-site': 'same-origin' });
    });
  });

  describe('Origin present but not allowed', () => {
    it.each(anyMethod)('rejects %s, even when Sec-Fetch-Site claims same-origin', async (method) => {
      await expectRejected(method, { origin: 'http://hacker.com' });
      await expectRejected(method, { origin: 'http://hacker.com', 'sec-fetch-site': 'same-origin' });
    });

    it('rejects an empty Origin, even when ALLOWED_ORIGINS holds an empty entry', async () => {
      process.env.ALLOWED_ORIGINS = `${allowed},,`;
      await expectRejected('GET', { origin: '' });
      await expectRejected('GET', { origin: '', 'sec-fetch-site': 'same-origin' });
    });

    it('compares origins exactly: no prefix, case or trailing-slash match', async () => {
      await expectRejected('GET', { origin: `${allowed}.evil.com` });
      await expectRejected('GET', { origin: 'HTTP://EXAMPLE.COM' });
      await expectRejected('GET', { origin: `${allowed}/` });
    });
  });

  describe('Origin: null (sandboxed iframe, issue #1096)', () => {
    it.each(anyMethod)('rejects %s whatever Sec-Fetch-Site says', async (method) => {
      await expectRejected(method, { origin: 'null' });
      await expectRejected(method, { origin: 'null', 'sec-fetch-site': 'same-origin' });
    });

    it('rejects it even when ALLOWED_ORIGINS lists "null"', async () => {
      process.env.ALLOWED_ORIGINS = `${allowed},null`;
      await expectRejected('GET', { origin: 'null' });
    });
  });

  describe('no Origin, Sec-Fetch-Site: same-origin', () => {
    it.each(anyMethod)('allows %s', async (method) => {
      await expectAllowed(method, { 'sec-fetch-site': 'same-origin' });
    });
  });

  describe('no Origin, any other Sec-Fetch-Site', () => {
    it.each(['cross-site', 'same-site', 'none', '', 'SAME-ORIGIN', 'same-origin, cross-site'])(
      'rejects Sec-Fetch-Site %j for every method',
      async (site) => {
        for (const method of anyMethod) {
          await expectRejected(method, { 'sec-fetch-site': site });
        }
      },
    );
  });

  describe('neither Origin nor Sec-Fetch-Site (non-browser client, old browser)', () => {
    it.each(['GET', 'HEAD'])('allows %s', async (method) => {
      await expectAllowed(method, {});
    });

    it.each(unsafeMethods)('rejects %s', async (method) => {
      await expectRejected(method, {});
    });

    it('rejects a request whose method is unknown or not upper-case', async () => {
      await expectRejected(undefined, {});
      await expectRejected('get', {});
    });
  });

  describe('the rejection', () => {
    it('is a 403 whose message is static: no origin, no ALLOWED_ORIGINS', async () => {
      const { err } = await decide('POST', { origin: 'http://hacker.com' });
      expect(err).toBeInstanceOf(CorsRejectedError);
      expect((err as CorsRejectedError).statusCode).toBe(403);
      expect(err?.message).toBe(CORS_REJECTED_MESSAGE);
      expect(err?.message).not.toContain('hacker.com');
      expect(err?.message).not.toContain(allowed);
      expect((err as CorsRejectedError).details).toBeUndefined();
    });

    it('is logged as a warning with what the rule looked at, for operators', async () => {
      vi.mocked(logger.warn).mockClear();
      await decide('POST', { origin: 'http://hacker.com', 'sec-fetch-site': 'cross-site' });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('ALLOWED_ORIGINS'),
        { origin: 'http://hacker.com', secFetchSite: 'cross-site', method: 'POST' },
      );
    });

    it.each([
      ['no Origin', {}],
      ['an empty Origin', { origin: '' }],
      ['Origin: null', { origin: 'null' }],
    ])('does not suggest ALLOWED_ORIGINS for %s, where the list cannot help', async (_label, headers) => {
      vi.mocked(logger.warn).mockClear();
      await decide('POST', headers);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.not.stringContaining('ALLOWED_ORIGINS'),
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('is not logged when the request is allowed', async () => {
      vi.mocked(logger.warn).mockClear();
      await decide('GET', {});
      await decide('POST', { origin: allowed });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('carries the same static message whatever the reason', async () => {
      const reasons = [
        await decide('GET', { origin: 'null' }),
        await decide('GET', { 'sec-fetch-site': 'cross-site' }),
        await decide('POST', {}),
      ];
      for (const { err } of reasons) {
        expect(err?.message).toBe(CORS_REJECTED_MESSAGE);
      }
    });
  });

  it('defaults to the Vite dev server origin when ALLOWED_ORIGINS is not set', async () => {
    delete process.env.ALLOWED_ORIGINS;
    await expectAllowed('POST', { origin: 'http://localhost:5173' });
    await expectRejected('POST', { origin: allowed });
  });
});
