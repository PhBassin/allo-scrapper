const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const REFRESH_TIMEOUT_MS = 10000;
const REFRESH_LOCK_NAME = 'auth-refresh';
const REFRESH_RACE_CODE = 'REFRESH_RACE';
const INVALID_CREDENTIALS_CODE = 'INVALID_CREDENTIALS';
const ERROR_BODY_TIMEOUT_MS = 3000;
const RACE_SETTLE_TIMEOUT_MS = 3000;
const RACE_SETTLE_POLL_MS = 50;

/**
 * How a refresh ended. `refused`: the server answered 401, the session is over.
 * `unanswered`: no usable answer (network error, page unload, time limit, 429,
 * 5xx, unexpected body), which says nothing about the session.
 */
type RefreshOutcome = 'renewed' | 'refused' | 'unanswered';

let refreshPromise: Promise<RefreshOutcome> | null = null;
let unauthorizedDispatched = false;

function getCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
  return match ? match[1] : null;
}

/**
 * Whether the JSON body carries this error `code`. The body stays readable.
 * A body that has not arrived within the time limit counts as having no code,
 * so that a stalled connection cannot hold back the refresh.
 */
async function hasErrorCode(response: Response, code: string): Promise<boolean> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeLimit = new Promise<undefined>((resolve) => {
    timeoutId = setTimeout(() => resolve(undefined), ERROR_BODY_TIMEOUT_MS);
  });
  try {
    const data = await Promise.race([response.clone().json(), timeLimit]);
    return data?.code === code;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * A 401 means "no valid session", unless the server says that a submitted
 * password is wrong: that one is an ordinary error, which no refresh can fix.
 */
async function isSessionRefused(response: Response): Promise<boolean> {
  return response.status === 401 && !(await hasErrorCode(response, INVALID_CREDENTIALS_CODE));
}

/**
 * A concurrent refresh (another tab, a retry) rotated the token first. The
 * server leaves our cookies alone in that case and the winner's response
 * carries the fresh ones.
 */
function isRefreshRace(response: Response): Promise<boolean> {
  return hasErrorCode(response, REFRESH_RACE_CODE);
}

/**
 * After a lost race, the winner's response may still be in flight: wait until
 * its fresh cookies land (every refresh plants a new csrf_token) before the
 * original request is retried. If they never do, nobody in this browser got
 * the successor token, so the refresh is refused. The logout that follows
 * `auth:unauthorized` then presents our stale token, which lets the server kill
 * the successor branch. A `silentUnauthorized` request dispatches no event, so
 * no logout follows and the successor stays valid.
 * Only meaningful without Web Locks: under the lock no other refresh of this
 * browser can be in flight, so nothing would ever land.
 */
async function waitForNewCsrfCookie(previous: string | null): Promise<boolean> {
  for (let waited = 0; waited < RACE_SETTLE_TIMEOUT_MS; waited += RACE_SETTLE_POLL_MS) {
    const current = getCsrfToken();
    if (current && current !== previous) return true;
    await new Promise((resolve) => setTimeout(resolve, RACE_SETTLE_POLL_MS));
  }
  const current = getCsrfToken();
  return current !== null && current !== previous;
}

async function refreshAccessToken(awaitRaceWinner: boolean): Promise<RefreshOutcome> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const csrfToken = getCsrfToken();
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);

    const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.status === 401) {
      const renewedByWinner =
        awaitRaceWinner && (await isRefreshRace(response)) && (await waitForNewCsrfCookie(csrfToken));
      return renewedByWinner ? 'renewed' : 'refused';
    }
    if (!response.ok) return 'unanswered';

    const data = await response.json();
    if (data.success) {
      if (data.data?.user) {
        localStorage.setItem('user', JSON.stringify(data.data.user));
      }
      return 'renewed';
    }
    return 'unanswered';
  } catch {
    return 'unanswered';
  }
}

export class ApiError extends Error {
  public status?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public data?: any;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(message: string, status?: number, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

function buildUrl(endpoint: string): string {
  return `${API_BASE_URL}${endpoint}`;
}

function applyDefaultHeaders(headers: Headers, options: RequestInit): void {
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
}

function applyCsrfHeader(headers: Headers, method: string): void {
  if (SAFE_METHODS.has(method)) return;
  const csrfToken = getCsrfToken();
  if (csrfToken) {
    headers.set('X-CSRF-Token', csrfToken);
  }
}

function buildRequestConfig(endpoint: string, options: RequestInit): { url: string; config: RequestInit; method: string } {
  const url = buildUrl(endpoint);
  const method = (options.method || 'GET').toUpperCase();

  const headers = new Headers(options.headers);
  applyDefaultHeaders(headers, options);
  applyCsrfHeader(headers, method);

  const config: RequestInit = {
    ...options,
    credentials: 'include',
    headers,
  };

  return { url, config, method };
}

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  if (response.headers.get('content-length') === '0') return undefined;

  const contentType = response.headers.get('content-type');
  if (contentType && contentType.includes('application/json')) {
    return response.json();
  }
  return response.text();
}

/** Detail of the `auth:unauthorized` event. */
export interface UnauthorizedDetail {
  /** The page on which the session expired, to open again after login. */
  from: { pathname: string; search: string; hash: string };
  reason: 'session_expired';
}

function dispatchUnauthorizedEvent(): void {
  if (unauthorizedDispatched) return;
  unauthorizedDispatched = true;
  const { pathname, search, hash } = window.location;
  const event = new CustomEvent<UnauthorizedDetail>('auth:unauthorized', {
    detail: {
      from: { pathname, search, hash },
      reason: 'session_expired',
    },
  });
  window.dispatchEvent(event);
}

/**
 * Serialize refreshes across tabs: they share the cookie jar, so two tabs
 * rotating the same refresh token at once would make the server see a reuse.
 * Every refresh plants a new csrf_token cookie, so if a new one appeared since
 * the failed request was sent (`csrfAtRequest`), another tab already rotated
 * the session and its fresh cookies are ours too — retrying the original
 * request is enough. A cleared cookie (another tab logged out) is not a
 * refresh: we refresh ourselves and let the server decide.
 * Without the Web Locks API, falls back to a per-tab refresh.
 */
async function refreshAcrossTabs(csrfAtRequest: string | null): Promise<RefreshOutcome> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return refreshAccessToken(true);

  return locks.request(REFRESH_LOCK_NAME, async () => {
    const csrfNow = getCsrfToken();
    if (csrfNow && csrfNow !== csrfAtRequest) return 'renewed';
    return refreshAccessToken(false);
  });
}

async function getRefreshedSession(csrfAtRequest: string | null): Promise<RefreshOutcome> {
  if (!refreshPromise) {
    refreshPromise = refreshAcrossTabs(csrfAtRequest)
      .then((outcome) => {
        // However the session was renewed (own refresh, another tab, a lost
        // race), a later expiry must be reported again.
        if (outcome === 'renewed') unauthorizedDispatched = false;
        return outcome;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

/**
 * Give up waiting for `promise` once `signal` aborts. The work behind it goes
 * on: a refresh is shared with other callers and rotates the token, so one
 * caller giving up must not cut it short.
 */
async function waitUnlessAborted<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise;

  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

type FetchResult =
  | { response: Response; retried: boolean; refreshFailure?: undefined }
  | { response: Response; retried: false; refreshFailure: Exclude<RefreshOutcome, 'renewed'> };

/**
 * A retry can still get a 401 after a successful renewal: the token version
 * was bumped (role or permission change) after the access token we retry with
 * was minted, e.g. one another tab refreshed just before the change. One more
 * refresh, keyed to the cookies of that retry, picks up the new version.
 */
const MAX_REFRESH_ATTEMPTS = 2;

async function executeWithRefresh(
  url: string,
  config: RequestInit,
  method: string,
  headers: Headers,
): Promise<FetchResult> {
  let csrfAtRequest = getCsrfToken();
  let response = await fetch(url, config);
  let retried = false;

  for (let attempt = 0; attempt < MAX_REFRESH_ATTEMPTS && (await isSessionRefused(response)); attempt++) {
    config.signal?.throwIfAborted();
    const outcome = await waitUnlessAborted(getRefreshedSession(csrfAtRequest), config.signal);
    if (outcome !== 'renewed') {
      return { response, retried: false, refreshFailure: outcome };
    }

    csrfAtRequest = getCsrfToken();
    if (csrfAtRequest && !SAFE_METHODS.has(method)) {
      headers.set('X-CSRF-Token', csrfAtRequest);
    }

    response = await fetch(url, { ...config, headers });
    retried = true;
  }

  return { response, retried };
}

function wrapNetworkError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  throw new ApiError(error instanceof Error ? error.message : 'Unknown network error', 0);
}

interface FetchClientOptions extends RequestInit {
  /**
   * Never dispatch `auth:unauthorized`, so that the caller alone decides what
   * a failure means: `ApiError(401)` is a session refused by the server, status
   * 0 a refresh that got no usable answer. Without this option, both failures
   * dispatch the event and throw `ApiError(401)`.
   */
  silentUnauthorized?: boolean;
}

type GetOptions = Pick<FetchClientOptions, 'silentUnauthorized' | 'signal'>;

async function fetchClient<T>(
  endpoint: string,
  { silentUnauthorized = false, ...options }: FetchClientOptions = {},
): Promise<T> {
  const { url, config, method } = buildRequestConfig(endpoint, options);
  const headers = config.headers instanceof Headers ? config.headers : new Headers(config.headers);

  try {
    const result = await executeWithRefresh(url, config, method, headers);

    const response = result.response;

    if (silentUnauthorized && result.refreshFailure === 'unanswered') {
      throw new ApiError('Session refresh got no usable answer', 0);
    }

    if (result.refreshFailure || (await isSessionRefused(response))) {
      if (!silentUnauthorized) dispatchUnauthorizedEvent();
      throw new ApiError('Unauthorized', 401);
    }

    const data = await readBody(response);

    if (!response.ok) {
      const errorMessage = (data as { error?: string } | undefined)?.error
        || `HTTP error! status: ${response.status}`;
      throw new ApiError(
        errorMessage,
        response.status,
        data,
      );
    }

    return data as T;
  } catch (error) {
    wrapNetworkError(error);
  }
}

function appendQueryParam(searchParams: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((v) => searchParams.append(`${key}[]`, String(v)));
  } else {
    searchParams.append(key, String(value));
  }
}

const apiClient = {
  get: <T>(
    endpoint: string,
    params?: Record<string, string | number | boolean | undefined | null | string[] | number[]>,
    options?: GetOptions,
  ) => {
    let url = endpoint;
    if (params) {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => appendQueryParam(searchParams, key, value));
      const queryString = searchParams.toString();
      if (queryString) {
        url += `?${queryString}`;
      }
    }
    return fetchClient<T>(url, { ...options, method: 'GET' });
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  post: <T>(endpoint: string, data?: any) =>
    fetchClient<T>(endpoint, { method: 'POST', body: data ? JSON.stringify(data) : undefined }),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  put: <T>(endpoint: string, data?: any) =>
    fetchClient<T>(endpoint, { method: 'PUT', body: data ? JSON.stringify(data) : undefined }),
  delete: <T>(endpoint: string) =>
    fetchClient<T>(endpoint, { method: 'DELETE' }),
};

export default apiClient;
