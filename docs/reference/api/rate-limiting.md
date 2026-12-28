# Rate Limiting

API rate limiting policies, headers, and configuration for Allo-Scrapper.

**Last updated:** March 6, 2026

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
- **Sliding window**: Requests counted within a rolling time window
- **Standard headers**: `X-RateLimit-*` headers included in all responses
- **Configurable**: All limits adjustable via environment variables
- **Tiered limits**: Different limits for different endpoint types
- **Per-account login throttle**: Failed logins are also counted per account, in Redis

### Strategy

Rate limits are applied **per IP address** using a sliding window algorithm. The protected and scraper limiters are the exception: a request carrying a current access token (the `access_token` cookie or a Bearer header) is counted **per user**, so users behind the same IP do not share a quota. Requests with a missing, invalid, expired or revoked token fall back to the IP.

```
Window: 15 minutes (default)
Max requests: Varies by endpoint type
Counter reset: Rolling (not fixed intervals)
```

**Example**: If you make 50 requests at 10:00 AM, the counter resets at 10:15 AM (not at the next hour).

### Cost of per-user keys

To tell a current access token from a revoked one, the protected and scraper limiters read the user's token version (one primary-key lookup on `users`) **before** they count the request. A token that is missing, expired or badly signed is discarded without touching the database.

- **Under the quota, the lookup is free**: `requireAuth` needs the same value and reuses it (`resolveAccessToken` in `server/src/utils/access-token.ts` resolves a request's token once).
- **A request these limiters reject with `429` still pays it**, and so does an authenticated request to `/api/scraper/progress`, which has the scraper limiter but no `requireAuth`. This is a deliberate trade-off: skipping the lookup would let a revoked token spend its user's quota, and caching the version would delay revocations.
- **The general limiter caps it**: it runs first on every `/api/*` route and is keyed by IP without any database access, so one IP causes at most `RATE_LIMIT_GENERAL_MAX` lookups per window (100 by default), no more than the same requests would cost on a public endpoint. Keep this in mind before raising the general limit far above the protected and scraper ones.

---

## Rate Limit Tiers

Different endpoint types have different rate limits to balance security and usability.

### Limit Summary Table

| Tier | Endpoint Pattern | Window | Max Requests | Env Variable |
|------|-----------------|--------|--------------|--------------|
| **General** | `/api/*` (all endpoints) | 15 min | 100 | `RATE_LIMIT_GENERAL_MAX` |
| **Authentication** | `/api/auth/login` | 15 min | 5 failed attempts¹ | `RATE_LIMIT_AUTH_MAX` |
| **User creation** | `POST /api/users` | 1 hour | 3 | `RATE_LIMIT_REGISTER_MAX` |
| **Protected** | `/api/reports/*` | 15 min | 60 | `RATE_LIMIT_PROTECTED_MAX` |
| **Scraper** | `/api/scraper/trigger` | 15 min | 10 | `RATE_LIMIT_SCRAPER_MAX` |
| **Public** | `/api/movies/*`, `/api/theaters/*` | 15 min | 100 | `RATE_LIMIT_PUBLIC_MAX` |

**¹ Note**: Authentication endpoint only counts **failed login attempts**. Successful logins don't count toward the limit (`skipSuccessfulRequests: true`).

---

### General API Limiter

**Applies to**: All `/api/*` routes (default/baseline limit)

**Default**: 100 requests per 15 minutes

**Purpose**: Prevent general API abuse

**Implementation**:
```typescript
// server/src/middleware/rate-limit.ts
export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,  // 15 minutes
  max: 100,                   // 100 requests
  standardHeaders: true,
  message: {
    success: false,
    error: 'Too many requests, please try again later.',
  },
});
```

---

### Authentication Limiter (Login)

**Applies to**: `/api/auth/login`

**Default**: 5 failed attempts per 15 minutes

**Purpose**: Prevent brute-force password attacks

**Special behavior**: 
- ✅ Successful logins **don't count** toward the limit
- ❌ Failed logins **do count**

**Example scenario**:
```
1. Failed login  (count: 1/5)
2. Failed login  (count: 2/5)
3. Successful login (count: 2/5 - not incremented)
4. Failed login  (count: 3/5)
5. Failed login  (count: 4/5)
6. Failed login  (count: 5/5)
7. Failed login  (BLOCKED - 429 response)
```

**Why this matters**: Legitimate users who forget their password aren't locked out after 5 total attempts, only after 5 consecutive failures.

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

**Applies to**: `/api/reports/*`

**Default**: 60 requests per 15 minutes, per user

**Purpose**: Allow authenticated users more requests than public users

**Usage**: Applied to mutation endpoints that require authentication but aren't as sensitive as authentication routes.

---

### Scraper Limiter

**Applies to**: `/api/scraper/trigger`

**Default**: 10 scrape requests per 15 minutes, per user

**Purpose**: Prevent triggering too many concurrent expensive scraping operations

**Why strict**: Scraping is an expensive operation that:
- Fetches external HTML pages
- Parses large amounts of data
- Writes to database
- Can overload external servers (AlloCiné)

---

### Public Endpoints Limiter

**Applies to**: 
- `/api/movies/*`
- `/api/theaters/*`
- Other public read endpoints

**Default**: 100 requests per 15 minutes

**Purpose**: Allow reasonable read access to public data

**Same as general limit**: Currently identical to `generalLimiter`, but separate for future customization.

---

## Rate Limit Headers

All API responses include **standard rate limit headers** (`RateLimit-*` format, not `X-RateLimit-*`).

### Response Headers

Every response includes these headers:

| Header | Description | Example |
|--------|-------------|---------|
| `RateLimit-Limit` | Maximum requests allowed in window | `100` |
| `RateLimit-Remaining` | Requests remaining in current window | `73` |
| `RateLimit-Reset` | Unix timestamp when limit resets | `1709739600` |

**Legacy headers** (`X-RateLimit-*`) are **disabled** (`legacyHeaders: false`).

---

### Example Response

**Successful request** (within limits):

```http
GET /api/movies HTTP/1.1
Host: localhost:3000

HTTP/1.1 200 OK
RateLimit-Limit: 100
RateLimit-Remaining: 73
RateLimit-Reset: 1709739600
Content-Type: application/json

{
  "success": true,
  "data": [...]
}
```

---

**Rate-limited request** (exceeded limit):

```http
POST /api/auth/login HTTP/1.1
Host: localhost:3000

HTTP/1.1 429 Too Many Requests
RateLimit-Limit: 5
RateLimit-Remaining: 0
RateLimit-Reset: 1709739600
Retry-After: 600
Content-Type: application/json

{
  "success": false,
  "error": "Too many login attempts, please try again after 15 minutes."
}
```

---

## Handling 429 Responses

When you exceed a rate limit, the API returns a **`429 Too Many Requests`** response.

### Response Format

```json
{
  "success": false,
  "error": "Too many requests, please try again later."
}
```

### Error Messages by Endpoint

| Endpoint | Error Message |
|----------|---------------|
| General API | "Too many requests, please try again later." |
| `/api/auth/login` | "Too many login attempts, please try again after 15 minutes." |
| `/api/auth/login`, [login throttle](#login-throttle-per-account) | "Too many failed login attempts, please try again later." |
| `POST /api/users` | "Too many requests, please try again later." |
| `/api/scraper/trigger` | "Too many scrape requests, please try again later." |
| Protected endpoints | "Too many requests to this resource, please try again later." |

---

### Client-Side Handling

**Check headers before retrying**:

```javascript
async function apiRequest(url) {
  const response = await fetch(url);
  
  if (response.status === 429) {
    const resetTime = parseInt(response.headers.get('RateLimit-Reset'));
    const now = Math.floor(Date.now() / 1000);
    const waitSeconds = resetTime - now;
    
    console.error(`Rate limited. Retry in ${waitSeconds} seconds.`);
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

All rate limits are configurable via environment variables.

### Environment Variables

**Window duration** (applies to all limits except user creation):
```bash
RATE_LIMIT_WINDOW_MS=900000  # 15 minutes (default)
```

**Per-tier limits**:
```bash
RATE_LIMIT_GENERAL_MAX=100          # General API
RATE_LIMIT_AUTH_MAX=5               # Authentication (failed attempts)
RATE_LIMIT_REGISTER_MAX=3           # User creation (POST /api/users)
RATE_LIMIT_REGISTER_WINDOW_MS=3600000  # User creation window (1 hour)
RATE_LIMIT_PROTECTED_MAX=60         # Protected endpoints
RATE_LIMIT_SCRAPER_MAX=10           # Scraper trigger
RATE_LIMIT_PUBLIC_MAX=100           # Public endpoints
```

**Login throttle** (environment only, not in Admin → Rate Limits):
```bash
LOGIN_THROTTLE_IP_MAX=5             # Failures per account + IP before a delay
LOGIN_THROTTLE_ACCOUNT_MAX=50       # Failures per account and hour, all IPs
```

---

### Adjusting Limits

**Production (stricter limits)**:
```bash
RATE_LIMIT_GENERAL_MAX=50           # Stricter general limit
RATE_LIMIT_AUTH_MAX=3               # Only 3 failed login attempts
RATE_LIMIT_SCRAPER_MAX=5            # Fewer scrape triggers
```

**Development (relaxed limits)**:
```bash
RATE_LIMIT_GENERAL_MAX=1000         # Generous for testing
RATE_LIMIT_AUTH_MAX=100             # Don't lock out during testing
RATE_LIMIT_SCRAPER_MAX=50           # Frequent scraping during dev
```

**High-traffic public API**:
```bash
RATE_LIMIT_PUBLIC_MAX=500           # Allow more public read requests
RATE_LIMIT_PROTECTED_MAX=200        # Allow more authenticated requests
```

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
# Make 6 failed login attempts
for i in {1..6}; do
  curl -X POST http://localhost:3000/api/auth/login \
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
# RateLimit-Limit: 100
# RateLimit-Remaining: 95
# RateLimit-Reset: 1709739600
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
5. **Respect Retry-After**: Wait the specified time before retrying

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

**Cause**: Endpoint doesn't have rate limiting middleware applied

**Solution**: Check that route uses the appropriate limiter:

```typescript
router.get('/movies', publicLimiter, getMovies);
```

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

Returns all configured rate limits with their current values and sources.

**Response (200 OK):**
```json
{
  "success": true,
  "data": {
    "general": { "max": 100, "windowMs": 900000, "source": "database" },
    "auth": { "max": 5, "windowMs": 900000, "source": "env" },
    "register": { "max": 3, "windowMs": 3600000, "source": "default" },
    "protected": { "max": 60, "windowMs": 900000, "source": "database" },
    "scraper": { "max": 10, "windowMs": 900000, "source": "database" },
    "public": { "max": 100, "windowMs": 900000, "source": "default" },
    "health": { "max": 10, "windowMs": 60000, "source": "default" }
  }
}
```

**`source` values:**
- `database` — Value was set via admin UI (highest priority)
- `env` — Value comes from environment variable
- `default` — Hard-coded default value

---

### Update Rate Limit Configuration

```http
PUT /api/admin/rate-limits
```

🔒 **Permission:** `ratelimits:update`

Updates one or more rate limit values. All fields are optional. See [When changes take effect](#when-changes-take-effect).

**Request Body:**
```json
{
  "general": { "max": 150, "windowMs": 900000 },
  "auth": { "max": 3 },
  "scraper": { "max": 5 }
}
```

**Validation constraints:**

| Tier | `max` range | `windowMs` range |
|------|------------|-----------------|
| `general` | 10–10000 | 60000–3600000 |
| `auth` | 1–100 | 60000–3600000 |
| `register` | 1–50 | 300000–86400000 |
| `protected` | 10–1000 | 60000–3600000 |
| `scraper` | 1–100 | 60000–3600000 |
| `public` | 10–10000 | 60000–3600000 |
| `health` | 1–100 | 10000–3600000 |

**Response (200 OK):**
```json
{
  "success": true,
  "data": {
    "updated": ["general", "auth", "scraper"],
    "message": "Rate limits updated. Changes apply within 30 seconds."
  }
}
```

**Example:**
```bash
curl -X PUT http://localhost:3000/api/admin/rate-limits \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"scraper": {"max": 5}, "auth": {"max": 3}}'
```

---

### Reset Rate Limits to Defaults

```http
POST /api/admin/rate-limits/reset
```

🔒 **Permission:** `ratelimits:reset`

Removes all database-stored overrides. All limits revert to environment variable values (or hard-coded defaults). See [When changes take effect](#when-changes-take-effect).

**Response (200 OK):**
```json
{
  "success": true,
  "data": {
    "message": "All rate limits reset to defaults."
  }
}
```

---

### Get Rate Limit Audit Log

```http
GET /api/admin/rate-limits/audit-log
```

🔒 **Permission:** `ratelimits:audit`

Returns a paginated history of all rate limit changes with user attribution.

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `limit` | integer | `50` | Max entries to return |
| `offset` | integer | `0` | Number of entries to skip |

**Response (200 OK):**
```json
{
  "success": true,
  "data": [
    {
      "id": 12,
      "tier": "scraper",
      "field": "max",
      "old_value": "10",
      "new_value": "5",
      "changed_by": 1,
      "changed_by_username": "admin",
      "changed_at": "2026-03-20T14:30:00.000Z"
    }
  ],
  "total": 1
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
