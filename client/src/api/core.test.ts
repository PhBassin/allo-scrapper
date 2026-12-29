import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient, { ApiError } from './core';

const originalLocation = window.location;

function setApiBaseUrl(value: string) {
  import.meta.env.VITE_API_BASE_URL = value;
}

function setCookie(name: string, value: string) {
  document.cookie = `${name}=${value}; path=/`;
}

function clearCookies() {
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0].trim();
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
  });
}

/** `onFetch` runs as the response is served (e.g. a concurrent response landing cookies). */
type MockResponse = { status: number; body?: unknown; contentType?: string; onFetch?: () => void };

function mockFetchSequence(responses: Array<MockResponse>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let i = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const r = responses[i++] ?? responses[responses.length - 1];
    r.onFetch?.();
    const headers = new Headers();
    const isJson = r.contentType ? r.contentType.includes('json') : r.body !== undefined;
    const contentType = r.contentType ?? (isJson ? 'application/json' : null);
    if (contentType) headers.set('content-type', contentType);
    if (r.body !== undefined) {
      const serialized = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      headers.set('content-length', String(serialized.length));
      return new Response(serialized, { status: r.status, headers });
    }
    headers.set('content-length', '0');
    return new Response(null, { status: r.status, headers });
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls };
}

describe('apiClient', () => {
  beforeEach(() => {
    setApiBaseUrl('/api');
    clearCookies();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true });
  });

  it('builds URL from endpoint and sets credentials include', async () => {
    const { calls } = mockFetchSequence([{ status: 200, body: JSON.stringify({ ok: true }) }]);
    const data = await apiClient.get('/foo');
    expect(data).toEqual({ ok: true });
    expect(calls[0].url).toBe('/api/foo');
    expect(calls[0].init.credentials).toBe('include');
  });

  it('serializes query params and supports array values', async () => {
    const { calls } = mockFetchSequence([{ status: 200, body: {} }]);
    await apiClient.get('/foo', { a: 1, b: ['x', 'y'], c: undefined, d: null });
    const url = new URL(calls[0].url, 'http://x');
    expect(url.pathname).toBe('/api/foo');
    expect(url.searchParams.get('a')).toBe('1');
    expect(url.searchParams.getAll('b[]')).toEqual(['x', 'y']);
    expect(url.searchParams.has('c')).toBe(false);
    expect(url.searchParams.has('d')).toBe(false);
  });

  it('sets JSON Content-Type and CSRF for non-GET methods', async () => {
    setCookie('csrf_token', 'csrf-abc');
    const { calls } = mockFetchSequence([{ status: 200, body: { id: 1 } }]);
    await apiClient.post('/foo', { hello: 'world' });
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-abc');
    expect(calls[0].init.body).toBe('{"hello":"world"}');
  });

  it('does not override existing Content-Type or set CSRF on GET', async () => {
    setCookie('csrf_token', 'csrf-abc');
    const { calls } = mockFetchSequence([{ status: 200, body: {} }]);
    await apiClient.put('/foo', { x: 1 });
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-abc');
  });

  it('returns text body when content-type is not JSON', async () => {
    mockFetchSequence([{ status: 200, body: 'plain', contentType: 'text/plain' }]);
    const data = await apiClient.get('/foo');
    expect(data).toBe('plain');
  });

  it('returns undefined for 204 No Content', async () => {
    mockFetchSequence([{ status: 204 }]);
    const data = await apiClient.get('/foo');
    expect(data).toBeUndefined();
  });

  it('throws ApiError on non-2xx with error message from payload', async () => {
    mockFetchSequence([{ status: 400, body: { error: 'bad input' } }]);
    await expect(apiClient.get('/foo')).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: 'bad input',
    });
  });

  it('refreshes access token on 401 and retries the original request', async () => {
    setCookie('csrf_token', 'csrf-1');
    // 1) initial 401, 2) /auth/refresh ok, 3) retry ok
    const { fn, calls } = mockFetchSequence([
      { status: 401, body: { error: 'no' } },
      { status: 200, body: { success: true } },
      { status: 200, body: { ok: 'after-refresh' } },
    ]);
    const data = await apiClient.get('/protected');
    expect(data).toEqual({ ok: 'after-refresh' });
    expect(fn).toHaveBeenCalledTimes(3);
    expect(calls[1].url).toBe('/api/auth/refresh');
    expect((calls[1].init as RequestInit).method).toBe('POST');
    expect(calls[2].url).toBe('/api/protected');
  });

  it('dispatches auth:unauthorized and throws when refresh fails', async () => {
    setCookie('csrf_token', 'csrf-1');
    mockFetchSequence([
      { status: 401, body: { error: 'no' } },
      { status: 401, body: { error: 'refresh failed' } },
    ]);
    const listener = vi.fn();
    window.addEventListener('auth:unauthorized', listener);
    await expect(apiClient.get('/protected')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    });
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener('auth:unauthorized', listener);
  });

  it('reports the full location of the page on which the session expired', async () => {
    // An expiry is reported once until a session is renewed: renew it first.
    mockFetchSequence([
      { status: 401, body: { error: 'no' } },
      { status: 200, body: { success: true } },
      { status: 200, body: {} },
      { status: 401, body: { error: 'no' } },
      { status: 401, body: { error: 'refresh failed' } },
    ]);
    await apiClient.get('/renew');
    window.history.replaceState(null, '', '/admin?tab=rapports&reportId=5#details');
    const listener = vi.fn();
    window.addEventListener('auth:unauthorized', listener);
    try {
      await expect(apiClient.get('/protected')).rejects.toMatchObject({ status: 401 });

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].detail).toEqual({
        from: { pathname: '/admin', search: '?tab=rapports&reportId=5', hash: '#details' },
        reason: 'session_expired',
      });
    } finally {
      window.removeEventListener('auth:unauthorized', listener);
      window.history.replaceState(null, '', '/');
    }
  });

  it('reuses a single in-flight refresh across concurrent 401s', async () => {
    setCookie('csrf_token', 'csrf-1');
    let refreshCalls = 0;
    const queue: Array<() => Response> = [];
    const enqueue = (r: () => Response) => queue.push(r);
    const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

    // First two 401s (one per concurrent request), then refresh, then two retries
    enqueue(() => new Response(null, { status: 401 }));
    enqueue(() => new Response(null, { status: 401 }));
    enqueue(() => {
      refreshCalls += 1;
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': '1' },
      });
    });
    enqueue(() => new Response(JSON.stringify({ ok: 'a' }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': '1' },
    }));
    enqueue(() => new Response(JSON.stringify({ ok: 'b' }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': '1' },
    }));

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        // Hold refresh until first 401 has landed
        await wait(20);
      }
      const next = queue.shift();
      if (!next) throw new Error('unexpected fetch call');
      return next();
    }));

    const [a, b] = await Promise.all([apiClient.get('/a'), apiClient.get('/b')]);
    expect([a, b].sort()).toEqual([{ ok: 'a' }, { ok: 'b' }].sort());
    expect(refreshCalls).toBe(1);
  });

  describe('cross-tab refresh (Web Locks)', () => {
    function stubLocks(beforeCallback: () => void = () => {}) {
      const request = vi.fn(async (_name: string, cb: () => Promise<boolean>) => {
        beforeCallback();
        return cb();
      });
      vi.stubGlobal('navigator', { ...navigator, locks: { request } });
      return request;
    }

    it('refreshes under the auth-refresh lock', async () => {
      setCookie('csrf_token', 'csrf-1');
      const request = stubLocks();
      const { calls } = mockFetchSequence([
        { status: 401, body: { error: 'no' } },
        { status: 200, body: { success: true } },
        { status: 200, body: { ok: 'after-refresh' } },
      ]);

      const data = await apiClient.get('/protected');

      expect(data).toEqual({ ok: 'after-refresh' });
      expect(request).toHaveBeenCalledWith('auth-refresh', expect.any(Function));
      expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/auth/refresh', '/api/protected']);
    });

    it('skips its own refresh when another tab rotated the session while waiting for the lock', async () => {
      setCookie('csrf_token', 'csrf-1');
      // The other tab's refresh lands (new CSRF cookie) before we get the lock.
      stubLocks(() => setCookie('csrf_token', 'csrf-2'));
      const { calls } = mockFetchSequence([
        { status: 401, body: { error: 'no' } },
        { status: 200, body: { ok: 'with-other-tab-cookies' } },
      ]);

      const data = await apiClient.post('/protected', { a: 1 });

      expect(data).toEqual({ ok: 'with-other-tab-cookies' });
      expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/protected']);
      expect((calls[1].init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-2');
    });

    it('skips its own refresh when another tab rotated the session while the failed request was in flight', async () => {
      setCookie('csrf_token', 'csrf-1');
      stubLocks();
      const { calls } = mockFetchSequence([
        // The other tab's refresh lands while our request is still in flight.
        { status: 401, body: { error: 'no' }, onFetch: () => setCookie('csrf_token', 'csrf-2') },
        { status: 200, body: { ok: 'with-other-tab-cookies' } },
      ]);

      const data = await apiClient.get('/protected');

      expect(data).toEqual({ ok: 'with-other-tab-cookies' });
      expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/protected']);
    });

    it('refreshes itself when the retry with another tab\'s token still gets a 401 (token version bumped)', async () => {
      setCookie('csrf_token', 'csrf-1');
      stubLocks();
      const { calls } = mockFetchSequence([
        // Another tab refreshed while our request was in flight...
        { status: 401, body: { error: 'no' }, onFetch: () => setCookie('csrf_token', 'csrf-2') },
        // ...but a role change bumped the token version after its refresh.
        { status: 401, body: { error: 'Invalid or expired token.' } },
        { status: 200, body: { success: true }, onFetch: () => setCookie('csrf_token', 'csrf-3') },
        { status: 200, body: { ok: 'new-version' } },
      ]);
      const listener = vi.fn();
      window.addEventListener('auth:unauthorized', listener);

      const data = await apiClient.get('/protected');

      expect(data).toEqual({ ok: 'new-version' });
      expect(calls.map((c) => c.url)).toEqual([
        '/api/protected', '/api/protected', '/api/auth/refresh', '/api/protected',
      ]);
      expect(listener).not.toHaveBeenCalled();
      window.removeEventListener('auth:unauthorized', listener);
    });

    it('reports unauthorized when the retry keeps failing after two refreshes', async () => {
      setCookie('csrf_token', 'csrf-1');
      stubLocks();
      const { calls } = mockFetchSequence([
        { status: 401, body: { error: 'no' } },
        { status: 200, body: { success: true }, onFetch: () => setCookie('csrf_token', 'csrf-2') },
        { status: 401, body: { error: 'no' } },
        { status: 200, body: { success: true }, onFetch: () => setCookie('csrf_token', 'csrf-3') },
        { status: 401, body: { error: 'no' } },
      ]);
      const listener = vi.fn();
      window.addEventListener('auth:unauthorized', listener);

      await expect(apiClient.get('/protected')).rejects.toMatchObject({ status: 401 });

      expect(calls).toHaveLength(5);
      expect(listener).toHaveBeenCalledTimes(1);
      window.removeEventListener('auth:unauthorized', listener);

      // The module reports an expiry once until a session is renewed: renew it
      // so later tests see their own report.
      mockFetchSequence([
        { status: 401, body: { error: 'no' } },
        { status: 200, body: { success: true }, onFetch: () => setCookie('csrf_token', 'csrf-4') },
        { status: 200, body: {} },
      ]);
      await apiClient.get('/protected');
    });

    it('still reports unauthorized when the locked refresh fails', async () => {
      setCookie('csrf_token', 'csrf-1');
      stubLocks();
      mockFetchSequence([
        { status: 401, body: { error: 'no' } },
        { status: 401, body: { error: 'refresh failed' } },
      ]);
      const listener = vi.fn();
      window.addEventListener('auth:unauthorized', listener);

      await expect(apiClient.get('/protected')).rejects.toMatchObject({ status: 401 });
      expect(listener).toHaveBeenCalledTimes(1);
      window.removeEventListener('auth:unauthorized', listener);
    });

    it('refreshes itself when another tab cleared the CSRF cookie (logout) while waiting', async () => {
      setCookie('csrf_token', 'csrf-1');
      stubLocks(() => {
        document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
      });
      const { calls } = mockFetchSequence([
        { status: 401, body: { error: 'no' } },
        { status: 401, body: { error: 'Invalid or expired refresh token.' } },
      ]);

      await expect(apiClient.get('/protected')).rejects.toMatchObject({ status: 401 });
      expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/auth/refresh']);
    });

    it('does not wait for a race winner under the lock: none can be in flight in this browser', async () => {
      vi.useFakeTimers();
      try {
        setCookie('csrf_token', 'csrf-1');
        stubLocks();
        const { calls } = mockFetchSequence([
          { status: 401, body: { error: 'expired' } },
          { status: 401, body: { success: false, error: 'already rotated', code: 'REFRESH_RACE' } },
        ]);

        const pending = apiClient.get('/protected');
        const assertion = expect(pending).rejects.toMatchObject({ status: 401 });
        await vi.advanceTimersByTimeAsync(0);
        await assertion;

        expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/auth/refresh']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('lost rotation race (REFRESH_RACE, no Web Locks)', () => {
    const raceResponse = (onFetch?: () => void): MockResponse => ({
      status: 401,
      body: { success: false, error: 'already rotated', code: 'REFRESH_RACE' },
      onFetch,
    });

    it('retries at once when the winner already planted its cookies', async () => {
      setCookie('csrf_token', 'csrf-1');
      const { calls } = mockFetchSequence([
        { status: 401, body: { error: 'expired' } },
        raceResponse(() => setCookie('csrf_token', 'csrf-2')),
        { status: 200, body: { ok: 'with-winner-cookies' } },
      ]);

      const data = await apiClient.post('/protected', { a: 1 });

      expect(data).toEqual({ ok: 'with-winner-cookies' });
      expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/auth/refresh', '/api/protected']);
      expect((calls[2].init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-2');
    });

    it('waits for the winner response still in flight before retrying', async () => {
      vi.useFakeTimers();
      try {
        setCookie('csrf_token', 'csrf-1');
        const { calls } = mockFetchSequence([
          { status: 401, body: { error: 'expired' } },
          raceResponse(),
          { status: 200, body: { ok: 'with-winner-cookies' } },
        ]);

        const pending = apiClient.get('/protected');
        await vi.advanceTimersByTimeAsync(200);
        expect(calls).toHaveLength(2);

        setCookie('csrf_token', 'csrf-2'); // the winner's response lands
        await vi.advanceTimersByTimeAsync(100);

        await expect(pending).resolves.toEqual({ ok: 'with-winner-cookies' });
        expect(calls).toHaveLength(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it('reports unauthorized without retrying when the winner cookies never land', async () => {
      vi.useFakeTimers();
      const listener = vi.fn();
      window.addEventListener('auth:unauthorized', listener);
      try {
        setCookie('csrf_token', 'csrf-1');
        const { calls } = mockFetchSequence([
          { status: 401, body: { error: 'expired' } },
          raceResponse(),
        ]);

        const pending = apiClient.get('/protected');
        const assertion = expect(pending).rejects.toMatchObject({ status: 401 });
        await vi.advanceTimersByTimeAsync(5000);
        await assertion;

        expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/auth/refresh']);
        expect(listener).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener('auth:unauthorized', listener);
        vi.useRealTimers();
      }
    });
  });

  describe('silentUnauthorized', () => {
    const failedRefresh: MockResponse[] = [
      { status: 401, body: { error: 'expired' } },
      { status: 401, body: { error: 'refresh failed' } },
    ];
    const still401AfterRetries: MockResponse[] = [
      { status: 401, body: { error: 'expired' } },
      { status: 200, body: { success: true } },
      { status: 401, body: { error: 'expired' } },
      { status: 200, body: { success: true } },
      { status: 401, body: { error: 'expired' } },
    ];
    const listener = vi.fn();

    // The module reports an expiry once until a session is renewed: renew it so
    // that "no event" can only come from the option, and later tests start clean.
    async function renewSession() {
      mockFetchSequence([
        { status: 401, body: { error: 'expired' } },
        { status: 200, body: { success: true } },
        { status: 200, body: {} },
      ]);
      await apiClient.get('/protected');
    }

    beforeEach(async () => {
      await renewSession();
      listener.mockClear();
      window.addEventListener('auth:unauthorized', listener);
    });

    afterEach(async () => {
      window.removeEventListener('auth:unauthorized', listener);
      await renewSession();
    });

    describe.each([
      { name: 'the refresh fails', responses: failedRefresh },
      { name: 'the retries still get a 401', responses: still401AfterRetries },
    ])('when $name', ({ responses }) => {
      it('throws ApiError(401) without dispatching auth:unauthorized', async () => {
        const { calls } = mockFetchSequence(responses);

        await expect(
          apiClient.get('/protected', undefined, { silentUnauthorized: true })
        ).rejects.toMatchObject({ name: 'ApiError', status: 401 });

        expect(calls).toHaveLength(responses.length);
        expect(listener).not.toHaveBeenCalled();
      });

      it('dispatches auth:unauthorized without the option', async () => {
        mockFetchSequence(responses);

        await expect(apiClient.get('/protected')).rejects.toMatchObject({ name: 'ApiError', status: 401 });

        expect(listener).toHaveBeenCalledTimes(1);
      });
    });

    describe.each<{ name: string; refresh: MockResponse }>([
      {
        name: 'is rejected by the network',
        refresh: {
          status: 0,
          onFetch: () => {
            throw new TypeError('Failed to fetch');
          },
        },
      },
      { name: 'answers 429', refresh: { status: 429, body: { error: 'Too many requests' } } },
      { name: 'answers 503', refresh: { status: 503, body: { error: 'Unavailable' } } },
      { name: 'answers 200 with an unreadable body', refresh: { status: 200, body: '{"succ' } },
      { name: 'answers 200 with an unexpected body', refresh: { status: 200, body: { success: false } } },
    ])('when the refresh $name', ({ refresh }) => {
      const responses: MockResponse[] = [{ status: 401, body: { error: 'expired' } }, refresh];

      it('throws a non-401 ApiError without dispatching auth:unauthorized', async () => {
        const { calls } = mockFetchSequence(responses);

        await expect(
          apiClient.get('/protected', undefined, { silentUnauthorized: true })
        ).rejects.toMatchObject({ name: 'ApiError', status: 0 });

        expect(calls.map((c) => c.url)).toEqual(['/api/protected', '/api/auth/refresh']);
        expect(listener).not.toHaveBeenCalled();
      });

      it('throws ApiError(401) and dispatches auth:unauthorized without the option', async () => {
        mockFetchSequence(responses);

        await expect(apiClient.get('/protected')).rejects.toMatchObject({ name: 'ApiError', status: 401 });

        expect(listener).toHaveBeenCalledTimes(1);
      });
    });

    describe('when the refresh reaches its own time limit', () => {
      beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) !== '/api/auth/refresh') return Promise.resolve(new Response(null, { status: 401 }));
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it.each([
        { silentUnauthorized: true, status: 0, events: 0 },
        { silentUnauthorized: false, status: 401, events: 1 },
      ])('throws status $status when silentUnauthorized is $silentUnauthorized', async ({ silentUnauthorized, status, events }) => {
        const assertion = expect(
          apiClient.get('/protected', undefined, { silentUnauthorized })
        ).rejects.toMatchObject({ name: 'ApiError', status });
        await vi.advanceTimersByTimeAsync(10_000);
        await assertion;

        expect(listener).toHaveBeenCalledTimes(events);
      });
    });

    it('treats a lost race whose winner never shows up as a refusal', async () => {
      vi.stubGlobal('navigator', {
        ...navigator,
        locks: { request: (_name: string, callback: () => Promise<unknown>) => callback() },
      });
      mockFetchSequence([
        { status: 401, body: { error: 'expired' } },
        { status: 401, body: { success: false, code: 'REFRESH_RACE' } },
      ]);

      await expect(
        apiClient.get('/protected', undefined, { silentUnauthorized: true })
      ).rejects.toMatchObject({ name: 'ApiError', status: 401 });

      expect(listener).not.toHaveBeenCalled();
    });

    it('does not suppress the event of a later non-silent failure', async () => {
      mockFetchSequence(failedRefresh);
      await expect(
        apiClient.get('/protected', undefined, { silentUnauthorized: true })
      ).rejects.toMatchObject({ status: 401 });
      expect(listener).not.toHaveBeenCalled();

      mockFetchSequence(failedRefresh);
      await expect(apiClient.get('/protected')).rejects.toMatchObject({ status: 401 });

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('still dispatches for a non-silent request sharing the same failed refresh', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));

      const results = await Promise.allSettled([
        apiClient.get('/silent', undefined, { silentUnauthorized: true }),
        apiClient.get('/loud'),
      ]);

      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe('signal', () => {
    it('stops waiting for the refresh when aborted, without aborting the shared refresh', async () => {
      const controller = new AbortController();
      let answerRefresh!: (res: Response) => void;
      let refreshSignal: AbortSignal | null | undefined;
      let refreshed = false;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/auth/refresh') {
          refreshSignal = init?.signal;
          return new Promise<Response>((resolve) => {
            answerRefresh = resolve;
          });
        }
        return new Response(null, { status: refreshed ? 204 : 401 });
      });
      vi.stubGlobal('fetch', fetchMock);

      const outcome = vi.fn();
      apiClient.get('/aborted', undefined, { signal: controller.signal }).catch(outcome);
      const other = apiClient.get('/other');
      await vi.waitFor(() => expect(refreshSignal).toBeDefined());

      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ name: 'ApiError', status: 0 }));
      expect(refreshSignal?.aborted).toBe(false);

      refreshed = true;
      answerRefresh(new Response(JSON.stringify({ success: true }), { status: 200 }));
      await expect(other).resolves.toBeUndefined();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/aborted', '/api/other', '/api/auth/refresh', '/api/other',
      ]);
    });

    it('does not start a refresh when aborted by the time the 401 lands', async () => {
      const controller = new AbortController();
      const { calls } = mockFetchSequence([{ status: 401, onFetch: () => controller.abort() }]);

      await expect(
        apiClient.get('/protected', undefined, { signal: controller.signal })
      ).rejects.toMatchObject({ name: 'ApiError', status: 0 });

      expect(calls.map((c) => c.url)).toEqual(['/api/protected']);
    });
  });

  describe('wrong password (INVALID_CREDENTIALS)', () => {
    const body = { success: false, error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' };
    const wrongPassword: MockResponse = { status: 401, body };
    const expired: MockResponse = { status: 401, body: { success: false, error: 'Invalid or expired token.' } };
    const renewed: MockResponse = { status: 200, body: { success: true } };
    const listener = vi.fn();

    // See `renewSession` above: start and end with an expiry not yet reported.
    async function renewSession() {
      mockFetchSequence([expired, renewed, { status: 200, body: {} }]);
      await apiClient.get('/protected');
    }

    beforeEach(async () => {
      await renewSession();
      listener.mockClear();
      window.addEventListener('auth:unauthorized', listener);
    });

    afterEach(async () => {
      window.removeEventListener('auth:unauthorized', listener);
      await renewSession();
    });

    it.each([
      { name: 'at once', responses: [wrongPassword] },
      { name: 'after a refresh', responses: [expired, renewed, wrongPassword] },
      { name: 'after the last refresh', responses: [expired, renewed, expired, renewed, wrongPassword] },
    ])('throws the server error without ending the session, when answered $name', async ({ responses }) => {
      const { calls } = mockFetchSequence([...responses, { status: 500, body: { error: 'unexpected fetch' } }]);

      await expect(apiClient.post('/auth/change-password', {})).rejects.toMatchObject({
        name: 'ApiError',
        status: 401,
        message: 'Current password is incorrect',
        data: body,
      });

      expect(calls).toHaveLength(responses.length);
      expect(listener).not.toHaveBeenCalled();
    });

    it.each<{ name: string; response: MockResponse }>([
      { name: 'an empty body', response: { status: 401 } },
      { name: 'a text body', response: { status: 401, body: 'Unauthorized', contentType: 'text/plain' } },
      { name: 'invalid JSON', response: { status: 401, body: '{"code":"INVALID_CRED', contentType: 'application/json' } },
      { name: 'a null JSON body', response: { status: 401, body: 'null', contentType: 'application/json' } },
      { name: 'another code', response: { status: 401, body: { error: 'no', code: 'OTHER' } } },
    ])('still handles a 401 with $name as an expired session', async ({ response }) => {
      const { calls } = mockFetchSequence([response, { status: 401, body: { error: 'refresh failed' } }]);

      await expect(apiClient.post('/auth/change-password', {})).rejects.toMatchObject({
        name: 'ApiError',
        status: 401,
        message: 'Unauthorized',
      });

      expect(calls.map((c) => c.url)).toEqual(['/api/auth/change-password', '/api/auth/refresh']);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    describe('when the body of the 401 never arrives', () => {
      let failBody: (reason: unknown) => void;

      /** A first 401 with headers only, then a renewed session. As in a browser, aborting the request fails its body. */
      function stubStalled401() {
        let refreshed = false;
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === '/api/auth/refresh') {
            refreshed = true;
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          }
          if (refreshed) return new Response(null, { status: 204 });
          const stalled = new ReadableStream({
            start: (stream) => {
              failBody = (reason) => stream.error(reason);
            },
          });
          init?.signal?.addEventListener('abort', () => failBody(init.signal?.reason));
          return new Response(stalled, { status: 401, headers: { 'content-type': 'application/json' } });
        });
        vi.stubGlobal('fetch', fetchMock);
        return () => fetchMock.mock.calls.map(([url]) => url);
      }

      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('gives up reading it after 3 s and refreshes the session', async () => {
        const fetchedUrls = stubStalled401();
        const succeeded = vi.fn();
        void apiClient.get('/protected').then(succeeded);

        await vi.advanceTimersByTimeAsync(2_999);
        expect(fetchedUrls()).toEqual(['/api/protected']);

        await vi.advanceTimersByTimeAsync(1);
        await vi.waitFor(() => expect(succeeded).toHaveBeenCalledTimes(1));
        expect(fetchedUrls()).toEqual(['/api/protected', '/api/auth/refresh', '/api/protected']);
        expect(listener).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);

        // The connection drops at last: nobody waits for that body any more, and
        // Vitest fails the run on an unhandled rejection.
        failBody(new TypeError('terminated'));
        await vi.advanceTimersByTimeAsync(0);
      });

      it('stops at once, without a refresh, when the request is aborted meanwhile', async () => {
        const fetchedUrls = stubStalled401();
        const controller = new AbortController();
        const failed = vi.fn();
        apiClient.get('/protected', undefined, { signal: controller.signal }).catch(failed);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(failed).not.toHaveBeenCalled();

        controller.abort();
        await vi.advanceTimersByTimeAsync(0);

        expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'ApiError', status: 0 }));
        expect(fetchedUrls()).toEqual(['/api/protected']);
        expect(listener).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });

  it('wraps network errors as ApiError with status 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    await expect(apiClient.get('/foo')).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      message: 'Failed to fetch',
    });
  });

  it('ApiError exposes status and data', () => {
    const e = new ApiError('boom', 418, { reason: 'teapot' });
    expect(e.name).toBe('ApiError');
    expect(e.status).toBe(418);
    expect(e.data).toEqual({ reason: 'teapot' });
  });
});
