# Rate Limiting

API rate limiting policies, headers, and configuration for Allo-Scrapper.

**Last updated:** December 28, 2026

**Related Documentation:**
- [API Reference](./README.md) - All API endpoints
- [Authentication API](./auth.md) - Authentication endpoints
- [Configuration Guide](../../getting-started/configuration.md) - Environment variables

---

## Table of Contents

- [Overview](#overview)
- [Rate Limit Tiers](#rate-limit-tiers)
- [Rate Limit Headers](#rate-limit-headers)
- [Handling 429 Responses](#handling-429-responses)
- [Configuration](#configuration)
- [Testing Rate Limits](#testing-rate-limits)
- [Bypassing Rate Limits](#bypassing-rate-limits)

---

## Overview

Allo-Scrapper uses **`express-rate-limit`** middleware to protect the API from abuse and ensure fair usage.

### Key Features

- **Per-IP rate limiting**: Limits are tracked by client IP address (IPv6 addresses are grouped by subnet)
- **Per-user rate limiting**: The protected and scraper limiters track authenticated requests by user instead
- **Fixed window**: Each window starts at the first request of a client and lasts a fixed time
- **Standard headers**: `RateLimit-*` headers included in `/api/*` responses (see [Rate Limit Headers](#rate-limit-headers))
- **Configurable**: All limits adjustable in **Admin → Rate Limits** (see [Configuration](#configuration))
- **Tiered limits**: Different limits for different endpoint types
- **Per-account login throttle**: Failed logins are also counted per account, in Redis

### Strategy

Rate limits are applied **per IP address** using a fixed window. The protected and scraper limiters are the exception: a request carrying a current access token (the `access_token` cookie or a Bearer header) is counted **per user**, so users behind the same IP do not share a quota. Requests with a missing, invalid, expired or revoked token fall back to the IP.

```
Window: 15 minutes (default)
Max requests: Varies by endpoint type
Counter reset: One window after the first request it counts
```

**Example**: If your first request is at 10:00 AM, all your requests until 10:15 AM are counted together, then the counter restarts from zero. The next window starts with your next request.

### Cost of per-user keys

To tell a current access token from a revoked one, the protected and scraper limiters read the user's token version (one primary-key lookup on `users`) **before** they count the request. A token that is missing, expired or badly signed is discarded without touching the database.

- **Under the quota, the lookup is free**: `requireAuth` needs the same value and reuses it (`resolveAccessToken` in `server/src/utils/access-token.ts` resolves a request's token once).
- **A request these limiters reject with `429` still pays it**, and so does an authenticated request to `/api/scraper/progress`, which has the scraper limiter but no `requireAuth`. This is a deliberate trade-off: skipping the lookup would let a revoked token spend its user's quota, and caching the version would delay revocations.
- **The general limiter caps it**: it runs first on every `/api/*` route except the health check, and is keyed by IP without any database access, so one IP causes at most `RATE_LIMIT_GENERAL_MAX` lookups per window (100 by default), no more than the same requests would cost on a public endpoint. Keep this in mind before raising the general limit far above the protected and scraper ones.

---

## Rate Limit Tiers

Different endpoint types have different rate limits to balance security and usability.

### Limit Summary Table

| Tier | Endpoint Pattern | Window | Max Requests | Env Variable |
|------|-----------------|--------|--------------|--------------|
| **General** | `/api/*` (all endpoints except `GET /api/health`) | 15 min | 100 | `RATE_LIMIT_GENERAL_MAX` |
| **Authentication** | `POST /api/auth/login`, `/api/auth/refresh`, `/api/auth/change-password` | 15 min | 5 failed requests, all three together¹ | `RATE_LIMIT_AUTH_MAX` |
| **User creation** | `POST /api/users` | 1 hour | 3 | `RATE_LIMIT_REGISTER_MAX` |
| **Protected** | Most routes that need a login: [full list](#protected-endpoints-limiter) | 15 min | 60 | `RATE_LIMIT_PROTECTED_MAX` |
| **Scraper** | `/api/scraper/trigger`, `/resume/:reportId`, `/status`, `/progress` | 15 min | 10 | `RATE_LIMIT_SCRAPER_MAX` |
| **Public** | `GET /api/movies/*`, `GET /api/theaters/*` | 15 min | 100 | `RATE_LIMIT_PUBLIC_MAX` |
| **Health check** | `GET /api/health` (loopback exempt²) | 1 min | 10 | `RATE_LIMIT_HEALTH_MAX` |

**¹ Note**: The authentication limiter only counts **failed requests** (status 400 or above). Successful ones don't count toward the limit (`skipSuccessfulRequests: true`).

**² Note**: Only requests sent from the server's own machine or container (`127.0.0.1`, `::1`) are exempt, such as the Docker health check of `docker-compose.yaml`. Other Docker or Kubernetes addresses are limited, Kubernetes HTTP probes included. The probes of `deploy/k8s/` send about 6 requests per minute: do not set this limit lower. The general limiter does not count health checks, so probes never use up the quota of the other endpoints.

---

### General API Limiter

**Applies to**: All `/api/*` routes (default/baseline limit), except `GET /api/health`, which only has the health check limiter

**Default**: 100 requests per 15 minutes

**Purpose**: Prevent general API abuse

**Implementation**:
```typescript
// server/src/middleware/rate-limit.ts
export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,  // 15 minutes
  max: 100,                   // 100 requests
  standardHeaders: true,
});
```

This is simplified: the real limiter is built from the `limiterSpecs` table and the current configuration.

---

### Authentication Limiter

**Applies to**: `POST /api/auth/login`, `POST /api/auth/refresh` and `POST /api/auth/change-password`

**Default**: 5 failed requests per 15 minutes, per IP, **shared by the three endpoints**

**Purpose**: Prevent brute-force attacks on passwords and refresh tokens

**Special behavior**: 
- ✅ Successful requests **don't count** toward the limit
- ❌ Failed requests **do count**: wrong password, missing field, missing or expired refresh token…
- Requests rejected earlier with a `403`, by the CORS or CSRF check, never reach the limiter and **don't count**
- Once the limit is reached, **every** request to the three endpoints is refused, even with the right password
- The `429` has no `Retry-After` header: see [Handling 429 Responses](#handling-429-responses)

**Example scenario**:
```
1. Failed login             (count: 1/5)
2. Failed session refresh   (count: 2/5)
3. Successful login         (count: 2/5 - not incremented)
4. Failed password change   (count: 3/5)
5. Failed login             (count: 4/5)
6. Failed login             (count: 5/5)
7. Any of the three         (BLOCKED - 429 response)
```

**Why this matters**: Normal use (logins, session refreshes) never uses up the limit. A success does not reset the count either: the failures don't have to be consecutive.

---

### Login Throttle (per account)

**Applies to**: `POST /api/auth/login`, after the authentication limiter

**Purpose**: Slow down password guessing on one account, even from many IPs

Source: `server/src/services/login-throttle.ts`. Domain term: see *Login throttle* in [CONTEXT.md](../../../CONTEXT.md).

| Counted per | Threshold | Then | Env Variable |
|-------------|-----------|------|--------------|
| Account + IP | 5 failures | Wait 1 minute; each new failure doubles the delay (2, 4, 8, then 15 minutes at most) | `LOGIN_THROTTLE_IP_MAX` |
| Account, all IPs | 50 failures in one hour | Wait until the hour that began with the first failure ends | `LOGIN_THROTTLE_ACCOUNT_MAX` |

- **While blocked, even the right password is refused**, without being checked. Refused attempts are not counted, so retrying does not extend the delay.
- **A successful login** clears the failures of that account + IP. The failures of the whole account stay, but the successful attempt is not one of them. Without a success, an IP's failures are forgotten one hour after the last one.
- **The username** is compared without surrounding spaces and in lowercase. Usernames themselves are case-sensitive, so two accounts that differ only by case (`alice` and `Alice`) **share their counters**: failures on one also block the other, and a successful login on one clears the failures of both from that IP.
- **IPv6 addresses** are grouped by subnet.
- **Unknown usernames are counted too**, so the answer does not reveal whether an account exists.
- **Counters live in Redis**: they survive a server restart and are shared by several servers.
- **Without Redis, logins still work**: after at most one second the attempt goes on without the throttle, and the server logs a warning. The authentication limiter, in memory, still applies.

A refused attempt gets a `429` with `Retry-After`, in seconds:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 60
Content-Type: application/json; charset=utf-8

{
  "success": false,
  "error": "Too many failed login attempts, please try again later."
}
```

**With the authentication limiter**: that limiter runs before the throttle and counts the failed requests of an IP to login, session refresh and password change, whatever the account. With the default settings it also stops an IP after 5 failures, for up to 15 minutes, so someone who mistypes their password usually meets it before the shorter delays above. A `429` from the throttle counts as a failure for that limiter. The throttle takes over when the guesses come from many IPs, after a server restart (which empties the limiter), or when `RATE_LIMIT_AUTH_MAX` is raised.

**To unblock an account at once**, delete its counters. This clears the throttle of every account:

```bash
docker compose exec ics-redis sh -c "redis-cli --scan --pattern 'login-throttle:*' | xargs -r redis-cli del"
```

---

### User Creation Limiter

**Applies to**: `POST /api/users` (on top of the protected endpoints limiter)

**Default**: 3 user creations per 1 hour, per IP

**Purpose**: Limit mass account creation, even from a compromised account with `users:create`

**Note**: The window is **1 hour** (longer than other limits). The setting keeps its historical name `register` (`RATE_LIMIT_REGISTER_*`, `register_max`).

**Configuration**:
```bash
RATE_LIMIT_REGISTER_MAX=3
RATE_LIMIT_REGISTER_WINDOW_MS=3600000  # 1 hour in milliseconds
```

---

### Protected Endpoints Limiter

**Applies to**:
- `/api/reports/*`
- `/api/users/*`
- `/api/roles/*`
- `/api/system/*`
- `/api/admin/rate-limits/*`
- `/api/scraper/schedules/*`
- `/api/settings/*`, except the public `GET /api/settings`
- `POST /api/theaters`, `PUT /api/theaters/:id` and `DELETE /api/theaters/:id`

**Default**: 60 requests per 15 minutes, per user, all these endpoints together

**Purpose**: Limit what one user can do, without sharing a quota between users behind the same IP

---

### Scraper Limiter

**Applies to**:
- `POST /api/scraper/trigger`
- `POST /api/scraper/resume/:reportId`
- `GET /api/scraper/status`
- `GET /api/scraper/progress`

The schedules (`/api/scraper/schedules/*`) use the protected limiter instead.

**Default**: 10 requests per 15 minutes, per user, the four endpoints together: reading the status or opening the progress stream counts too

**Purpose**: Prevent triggering too many concurrent expensive scraping operations

**Why strict**: Scraping is an expensive operation that:
- Fetches external HTML pages
- Parses large amounts of data
- Writes to database
- Can overload external servers (AlloCiné)

---

### Public Endpoints Limiter

**Applies to**: 
- `GET /api/movies`, `GET /api/movies/search` and `GET /api/movies/:id`
- `GET /api/theaters` and `GET /api/theaters/:id`

The other public endpoints, such as `GET /api/settings` and `GET /api/theme.css`, only have the general limiter.

**Default**: 100 requests per 15 minutes, per IP

**Purpose**: Allow reasonable read access to public data

**Same default as the general limit**: Each request counts toward both limiters, so with the default values the general one is reached first or at the same time.

---

## Rate Limit Headers

Every `/api/*` response that reaches the rate limiters includes **standard rate limit headers** (`RateLimit-*` format, not `X-RateLimit-*`).

### Response Headers

| Header | Description | Example |
|--------|-------------|---------|
| `RateLimit-Policy` | Limit and window length in seconds | `100;w=900` |
| `RateLimit-Limit` | Maximum requests allowed in window | `100` |
| `RateLimit-Remaining` | Requests remaining in current window | `73` |
| `RateLimit-Reset` | **Seconds** until the window resets (not a timestamp) | `600` |

**Legacy headers** (`X-RateLimit-*`) are **disabled** (`legacyHeaders: false`).

### Which Limiter the Headers Describe

Only the general, protected and health check limiters send these headers (`standardHeaders: true`). The general limiter runs first on every `/api/*` route except `GET /api/health`; the protected limiter then replaces its values with its own. The headers of `GET /api/health` come from the health check limiter; exempt requests (loopback) get none.

The authentication, user creation, scraper and public limiters send **no headers of their own**. On their endpoints, the headers describe the general limiter, or the protected one for `POST /api/users`. So `RateLimit-Remaining` can be well above 0 on a `429`.

---

### Example Response

**Successful request** (within limits):

```http
GET /api/movies HTTP/1.1
Host: localhost:3000

HTTP/1.1 200 OK
RateLimit-Policy: 100;w=900
RateLimit-Limit: 100
RateLimit-Remaining: 73
RateLimit-Reset: 600
Content-Type: application/json

{
  "success": true,
  "data": [...]
}
```

---

**Rate-limited request** (general limit exceeded):

```http
GET /api/movies HTTP/1.1
Host: localhost:3000

HTTP/1.1 429 Too Many Requests
RateLimit-Policy: 100;w=900
RateLimit-Limit: 100
RateLimit-Remaining: 0
RateLimit-Reset: 600
Retry-After: 600
Content-Type: text/html; charset=utf-8

Too many requests, please try again later.
```

**Rate-limited login** (authentication limit exceeded): there is no `Retry-After`, and the `RateLimit-*` headers are those of the general limiter.

```http
POST /api/auth/login HTTP/1.1
Host: localhost:3000
Origin: http://localhost:3000

HTTP/1.1 429 Too Many Requests
RateLimit-Policy: 100;w=900
RateLimit-Limit: 100
RateLimit-Remaining: 94
RateLimit-Reset: 600
Content-Type: text/html; charset=utf-8

Too many requests, please try again later.
```

---

## Handling 429 Responses

When you exceed a rate limit, the API returns a **`429 Too Many Requests`** response.

### Response Format

Most limiters answer with the default message of `express-rate-limit`, as **plain text, not JSON**:

```
Too many requests, please try again later.
```

Only the health check limiter and the [login throttle](#login-throttle-per-account) answer with JSON. Check the status code before parsing the body.

### Response by Limiter

| Limiter | Body | `Retry-After` |
|---------|------|---------------|
| General | Text: `Too many requests, please try again later.` | Yes |
| Authentication | Text: `Too many requests, please try again later.` | **No** |
| User creation | Text: `Too many requests, please try again later.` | **No** |
| Protected | Text: `Too many requests, please try again later.` | Yes |
| Scraper | Text: `Too many requests, please try again later.` | **No** |
| Public | Text: `Too many requests, please try again later.` | **No** |
| Health check | JSON: `{"success":false,"error":"Too many health check requests"}` | Yes |
| [Login throttle](#login-throttle-per-account) | JSON: `{"success":false,"error":"Too many failed login attempts, please try again later."}` | Yes |

Without `Retry-After`, the exact delay is unknown: it is at most the limiter's window (15 minutes by default, 1 hour for user creation).

---

### Client-Side Handling

**Check the status and `Retry-After` before retrying**:

```javascript
async function apiRequest(url) {
  const response = await fetch(url);
  
  if (response.status === 429) {
    // Seconds; null when the limiter does not send it
    const retryAfter = response.headers.get('Retry-After');
    
    console.error(retryAfter
      ? `Rate limited. Retry in ${retryAfter} seconds.`
      : 'Rate limited. Retry later.');
    throw new Error('Rate limit exceeded');
  }
  
  return response.json();
}
```

---

### Exponential Backoff

For automated clients, use **exponential backoff**:

```javascript
async function fetchWithRetry(url, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url);
      
      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After') || 60;
        const delay = retryAfter * 1000 * Math.pow(2, attempt - 1);
        
        console.log(`Rate limited. Waiting ${delay}ms before retry ${attempt}/${maxRetries}`);
        await sleep(delay);
        continue;
      }
      
      return response;
    } catch (error) {
      if (attempt === maxRetries) throw error;
    }
  }
}
```

---

## Configuration

Change the limits in **Admin → Rate Limits** or with the [Admin Rate Limit API](#admin-rate-limit-api). They are stored in the `rate_limit_configs` table.

### Environment Variables

**The database wins over the `RATE_LIMIT_*` variables.** A migration creates the `rate_limit_configs` row with the default limits, so these variables only apply if that row is missing or cannot be read, which does not happen in a normal installation. `docker-compose.yaml` does not pass them to the `ics-web` container either.

**Window duration** (applies to all limits except user creation and health check):
```bash
RATE_LIMIT_WINDOW_MS=900000  # 15 minutes (default)
```

**Per-tier limits**:
```bash
RATE_LIMIT_GENERAL_MAX=100          # General API
RATE_LIMIT_AUTH_MAX=5               # Authentication (failed requests)
RATE_LIMIT_REGISTER_MAX=3           # User creation (POST /api/users)
RATE_LIMIT_REGISTER_WINDOW_MS=3600000  # User creation window (1 hour)
RATE_LIMIT_PROTECTED_MAX=60         # Protected endpoints
RATE_LIMIT_SCRAPER_MAX=10           # Scraper trigger
RATE_LIMIT_PUBLIC_MAX=100           # Public endpoints
RATE_LIMIT_HEALTH_MAX=10            # Health check
RATE_LIMIT_HEALTH_WINDOW_MS=60000   # Health check window (1 minute)
```

**Login throttle** (environment only, not in Admin → Rate Limits):
```bash
LOGIN_THROTTLE_IP_MAX=5             # Failures per account + IP before a delay
LOGIN_THROTTLE_ACCOUNT_MAX=50       # Failures per account and hour, all IPs
```

---

### Adjusting Limits

Set these values in **Admin → Rate Limits**. The names below are the fields of the [Admin Rate Limit API](#update-rate-limit-configuration), which also gives the allowed ranges.

| Use case | Example values |
|----------|----------------|
| Production (stricter limits) | `generalMax` 50, `authMax` 3, `scraperMax` 5 |
| Development (relaxed limits) | `generalMax` 1000, `authMax` 50, `scraperMax` 50 |
| High-traffic public API | `generalMax` 1000, `publicMax` 500, `protectedMax` 200 |

The general limit counts every `/api/*` request of an IP, except health checks: raise it too, or it is reached before the others.

---

### Disabling Rate Limiting (NOT RECOMMENDED)

Rate limiting is **automatically disabled** in test environments when `req.ip` is undefined.

**Do NOT disable in production**. Rate limits are critical for:
- Security (brute-force protection)
- Stability (prevent DoS)
- Fair usage (prevent abuse)

---

## Testing Rate Limits

### Manual Testing with curl

**Test general API limit**:
```bash
# Make 101 requests rapidly
for i in {1..101}; do
  curl -i http://localhost:3000/api/movies
done

# The 101st request should return 429
```

**Test authentication limit**:
```bash
# Make 6 failed login attempts (without an allowed Origin, the answer is 403 and is not counted)
for i in {1..6}; do
  curl -i -X POST http://localhost:3000/api/auth/login \
    -H "Origin: http://localhost:3000" \
    -H "Content-Type: application/json" \
    -d '{"username":"wrong","password":"wrong"}'
done

# The 6th request should return 429
```

---

### Automated Testing

**Test file**: `server/src/middleware/rate-limit.test.ts`

```bash
cd server
npm run test -- rate-limit.test.ts
```

**Test environment**: Rate limits are skipped when `req.ip` is undefined (prevents test failures).

---

### Check Remaining Requests

**Before hitting the limit**:
```bash
curl -I http://localhost:3000/api/movies | grep RateLimit

# Output:
# RateLimit-Policy: 100;w=900
# RateLimit-Limit: 100
# RateLimit-Remaining: 95
# RateLimit-Reset: 600
```

---

## Bypassing Rate Limits

### For Admin Users (Future Enhancement)

**Not currently implemented**, but you could add:

```typescript
// server/src/middleware/rate-limit.ts
const skipRateLimitForAdmin = (req: any) => {
  return req.user?.role === 'admin';
};

export const generalLimiter = rateLimit({
  // ... other config
  skip: (req) => !req.ip || skipRateLimitForAdmin(req),
});
```

### For Specific IPs (Whitelisting)

**Add to rate-limit.ts**:

```typescript
const WHITELISTED_IPS = ['127.0.0.1', '192.168.1.100'];

const skipWhitelisted = (req: any) => {
  return WHITELISTED_IPS.includes(req.ip);
};

export const generalLimiter = rateLimit({
  skip: (req) => !req.ip || skipWhitelisted(req),
  // ... other config
});
```

---

## Best Practices

### For API Clients

1. **Monitor headers**: Check `RateLimit-Remaining` before making requests
2. **Implement backoff**: Use exponential backoff on 429 responses
3. **Cache responses**: Don't repeatedly request the same data
4. **Batch requests**: Combine multiple operations when possible
5. **Respect Retry-After**: When the header is present, wait the specified time before retrying

### For API Operators

1. **Set realistic limits**: Balance security and usability
2. **Monitor 429 responses**: Track rate limit violations
3. **Adjust per environment**: Stricter in prod, relaxed in dev
4. **Consider authenticated tiers**: Give authenticated users higher limits
5. **Document limits**: Clearly communicate limits to API consumers

---

## Troubleshooting

### "Too many requests" but I haven't made many

**Cause**: Multiple clients behind same IP (NAT, corporate proxy)

**Solution**: 
- Increase limits for that use case
- Authenticated requests to the protected and scraper endpoints are already counted per user; the other limiters stay per IP

---

### Rate limit headers missing

**Cause**: The request did not reach the general limiter: it is outside `/api`, it was rejected earlier (for example `403 CSRF token missing or invalid.`), or it is a health check sent from the server itself, which is exempt

**Solution**: Check the path and the status code. Every other `/api/*` response carries the headers: see [Which Limiter the Headers Describe](#which-limiter-the-headers-describe).

---

### Test failures due to rate limiting

**Cause**: Test environment not properly detected

**Solution**: Ensure `req.ip` is undefined in tests, or mock the middleware.

---

## Admin Rate Limit API

Rate limits can be managed at runtime via the REST API without restarting the server.

### When changes take effect

The values live in the `rate_limit_configs` table. The server instance that handles an update or a reset applies the new values at once. Every instance also re-reads the table every 60 seconds, so other instances pick up the change within a minute.

When a limit or a window really changes, the server rebuilds all its limiters, and every counter restarts from zero on that instance. This happens only on a real change: re-reading an unchanged row, or saving the same values again, leaves the counters and their windows as they are.

### Get Current Rate Limit Configuration

```http
GET /api/admin/rate-limits
```

🔒 **Permission:** `ratelimits:read`

Returns the current limits and where they come from.

**Response (200 OK):**
```json
{
  "success": true,
  "data": {
    "config": {
      "windowMs": 900000,
      "generalMax": 100,
      "authMax": 5,
      "registerMax": 3,
      "registerWindowMs": 3600000,
      "protectedMax": 60,
      "scraperMax": 10,
      "publicMax": 100,
      "healthMax": 10,
      "healthWindowMs": 60000
    },
    "source": "database",
    "updatedAt": "2026-03-20T14:30:00.000Z",
    "updatedBy": { "id": 1, "username": "admin" },
    "environment": "production"
  }
}
```

`updatedBy` is `null` as long as nobody has changed the limits, or once the user who changed them last is deleted.

**`source` values** (one for the whole configuration):
- `database` — The `rate_limit_configs` row. This is the normal case, even if nobody has changed the default limits
- `env` — The row is missing or cannot be read, and at least one `RATE_LIMIT_*` variable is set
- `default` — The row is missing or cannot be read, and no variable is set

With `env` and `default`, `updatedAt`, `updatedBy` and `environment` are `null`.

---

### Update Rate Limit Configuration

```http
PUT /api/admin/rate-limits
```

🔒 **Permission:** `ratelimits:update`

Updates one or more rate limit values. All fields are optional; the fields you leave out keep their value. See [When changes take effect](#when-changes-take-effect).

**Request Body:** a flat object of numbers.
```json
{
  "generalMax": 150,
  "authMax": 3,
  "scraperMax": 5
}
```

**Validation constraints** (also returned by [`GET /api/admin/rate-limits/constraints`](#get-validation-constraints)):

| Field | Allowed range |
|-------|---------------|
| `windowMs` | 60000–3600000 (1 minute to 1 hour) |
| `generalMax` | 10–1000 |
| `authMax` | 3–50 |
| `registerMax` | 1–20 |
| `registerWindowMs` | 300000–86400000 (5 minutes to 24 hours) |
| `protectedMax` | 10–500 |
| `scraperMax` | 5–100 |
| `publicMax` | 20–1000 |
| `healthMax` | 5–100 |
| `healthWindowMs` | 60000 only (1 minute) |

`windowMs` is shared by all limiters except user creation and health check.

**Response (200 OK):** the whole configuration after the update.
```json
{
  "success": true,
  "data": {
    "config": {
      "windowMs": 900000,
      "generalMax": 150,
      "authMax": 3,
      "registerMax": 3,
      "registerWindowMs": 3600000,
      "protectedMax": 60,
      "scraperMax": 5,
      "publicMax": 100,
      "healthMax": 10,
      "healthWindowMs": 60000
    },
    "source": "database",
    "updatedAt": "2026-03-20T14:30:00.000Z",
    "updatedBy": { "id": 1, "username": "" },
    "environment": "production",
    "message": "Rate limits updated. Changes take effect immediately."
  }
}
```

`updatedBy.username` is always empty in this response; `GET /api/admin/rate-limits` gives the name.

**Errors (400):** `<field> must be a number` · `Unknown field: <field>` · `<field> must be between <min> and <max> <unit>`

**Example** (see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`):
```bash
curl -b cookies.txt -X PUT http://localhost:3000/api/admin/rate-limits \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"scraperMax": 5, "authMax": 3}'
```

---

### Reset Rate Limits to Defaults

```http
POST /api/admin/rate-limits/reset
```

🔒 **Permission:** `ratelimits:reset`

Writes the built-in default limits to the database. The `RATE_LIMIT_*` environment variables are not used. See [When changes take effect](#when-changes-take-effect).

**Response (200 OK):** the same format as an [update](#update-rate-limit-configuration), with the default values and this message:
```json
{
  "message": "Rate limits reset to default values"
}
```

---

### Get Rate Limit Audit Log

```http
GET /api/admin/rate-limits/audit
```

🔒 **Permission:** `ratelimits:audit`

Returns a paginated history of all rate limit changes, newest first. An update or a reset adds one entry per field that really changed.

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `limit` | integer | `50` | Max entries to return, from 1 to 200. A value outside this range is brought back to the nearest bound |
| `offset` | integer | `0` | Number of entries to skip. A negative value counts as 0 |
| `userId` | integer | — | Only the changes made by this user |

**Response (200 OK):**
```json
{
  "success": true,
  "data": {
    "logs": [
      {
        "id": 12,
        "changed_at": "2026-03-20T14:30:00.000Z",
        "changed_by": 1,
        "changed_by_username": "admin",
        "changed_by_role": "admin",
        "field_name": "scraper_max",
        "old_value": "10",
        "new_value": "5",
        "user_ip": "192.168.1.20",
        "user_agent": "Mozilla/5.0"
      }
    ],
    "total": 1,
    "limit": 50,
    "offset": 0
  }
}
```

When a user is deleted, their entries stay: `changed_by` becomes `null`, while `changed_by_username` and `changed_by_role` are kept. `userId` no longer finds them.

`field_name` is the database column (`scraper_max`), not the API field (`scraperMax`).

---

### Get Validation Constraints

```http
GET /api/admin/rate-limits/constraints
```

🔒 **Permission:** `ratelimits:read`

Returns the allowed range of every field of the [update](#update-rate-limit-configuration).

**Response (200 OK)**, shortened to two fields:
```json
{
  "success": true,
  "data": {
    "windowMs": { "min": 60000, "max": 3600000, "unit": "milliseconds" },
    "generalMax": { "min": 10, "max": 1000, "unit": "requests" }
  }
}
```

---

## Related Documentation

- [API Reference](./README.md) - All API endpoints
- [Authentication API](./auth.md) - Login and authentication
- [Configuration Guide](../../getting-started/configuration.md) - Environment setup
- [Security Policy](../../../SECURITY.md) - How to report a vulnerability

---

[← Back to API Reference](./README.md)
