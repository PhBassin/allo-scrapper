# API Overview

**Last updated:** December 28, 2026 | Status: Current ✅

Complete reference for the Allo-Scrapper REST API.

**Related Documentation:**
- [Health Check](./health.md) - Service health endpoint
- [Theaters](./theaters.md) - Theater management endpoints
- [Movies](./movies.md) - Movie data endpoints
- [Authentication](./auth.md) - Auth endpoints
- [Scraper](./scraper.md) - Scraping control endpoints
- [Reports](./reports.md) - Scrape reports endpoints
- [Settings](./settings.md) - Settings management
- [Users](./users.md) - User management
- [System](./system.md) - System information
- [../../getting-started/configuration.md](../../getting-started/configuration.md) - Environment variables
- [../../reference/database/](../../reference/database/) - Database schema

---

## Table of Contents

- [Base URL](#base-url)
- [Response Format](#response-format)
- [Authentication](#authentication)
- [Rate Limiting](#rate-limiting)
- [Endpoints](#endpoints)

---

## Base URL

- **Development**: `http://localhost:3000/api`
- **Production**: `https://your-domain.com/api`

---

## Response Format

All endpoints except `GET /api/health` return:

```json
{
  "success": true,
  "data": {}
}
```

Error responses:
```json
{
  "success": false,
  "error": "Error message"
}
```

---

## Authentication

Protected endpoints require JWT authentication:
- **Login**: `POST /api/auth/login` to obtain a token
- **Authorization Header**: `Authorization: Bearer <token>`

**First login:** the user is `admin`, with a random password logged once at the first start: see [Log In as Admin](../../getting-started/installation.md#1-log-in-as-admin). Change it after the first login.

### JWT Payload

JWTs contain user information and permissions for role-based access control:

```json
{
  "id": 1,
  "username": "admin",
  "role_name": "admin",
  "is_system_role": true,
  "permissions": ["users:list", "users:create", "scraper:trigger", "..."]
}
```

**Token Properties:**
- **Expiry**: `JWT_EXPIRES_IN` (default `15m`), renewed silently via `POST /api/auth/refresh`
- **Permissions**: Baked in when the token is minted; a role or permission change rejects the token at once (token version) and the web client refreshes it into the new permissions, without a re-login
- **Admin Bypass**: System admin role has access to all endpoints

### Permission-Based Access

Most endpoints now require specific permissions instead of just admin role:

- `POST /api/scraper/trigger` - Requires `scraper:trigger` permission (`scraper:trigger_single` is enough for one theater)
- `/api/scraper/schedules` - Requires the `scraper:schedules:*` permission of each action
- `GET /api/reports` - Requires `reports:list` permission
- `GET /api/reports/:id` - Requires `reports:view` permission
- `PUT /api/settings` - Requires `settings:update` permission
- `POST /api/settings/reset` - Requires `settings:reset` permission
- `POST /api/users` - Requires `users:create` permission
- `PUT /api/users/:id/role` - Requires `users:update` permission
- `DELETE /api/users/:id` - Requires `users:delete` permission

See [Roles & Permissions Reference](../roles-and-permissions.md) for complete permission list.

**Example:**
```bash
# Login and save token (the Origin must be in ALLOWED_ORIGINS)
TOKEN=$(curl -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<your-password>"}' | jq -r '.data.token')

# Use token for protected endpoints
curl http://localhost:3000/api/reports \
  -H "Authorization: Bearer $TOKEN"
```

---

## Rate Limiting

All API endpoints are protected with rate limiting to prevent abuse and ensure service availability. This is a summary: see the [rate limiting reference](./rate-limiting.md) for the details.

### Rate Limits by Endpoint Type

| Endpoint Type | Limit | Window | Description |
|--------------|-------|--------|-------------|
| **General API** | 100 requests | 15 minutes | Applies to all `/api/*` routes except `/api/health` |
| **Authentication** | 5 failed requests | 15 minutes | Login, session refresh and password change together (successful requests don't count) |
| **User Creation** | 3 requests | 1 hour | `POST /api/users` |
| **Protected Endpoints** | 60 requests | 15 minutes | Most routes that need a login ([full list](./rate-limiting.md#protected-endpoints-limiter)), per user |
| **Scraper** | 10 requests | 15 minutes | `/api/scraper/trigger`, `/resume/:reportId`, `/status` and `/progress`, per user |
| **Public Endpoints** | 100 requests | 15 minutes | `GET /api/movies/*`, `GET /api/theaters/*` |
| **Health Check** | 10 requests | 1 minute | `/api/health` (requests from the server itself are exempt) |

Failed logins are also limited per account by the [login throttle](./rate-limiting.md#login-throttle-per-account).

### Rate Limit Headers

Responses of `/api/*` routes include these headers (except health checks sent from the server itself):
- `RateLimit-Policy` - Limit and window length in seconds
- `RateLimit-Limit` - Maximum requests allowed in the window
- `RateLimit-Remaining` - Requests remaining in current window
- `RateLimit-Reset` - Seconds until the window resets (not a timestamp)

They do not always describe the limit that is reached: see [Which Limiter the Headers Describe](./rate-limiting.md#which-limiter-the-headers-describe).

### 429 Response Format

When a rate limit is exceeded, the API returns a `429 Too Many Requests` response. For most limits, the body is **plain text, not JSON**:

```
Too many requests, please try again later.
```

Only the health check limit and the login throttle answer with JSON. `Retry-After` (in seconds) is sent by the general, protected and health check limits and by the login throttle, but **not** by the authentication, user creation, scraper and public limits. See [Response by Limiter](./rate-limiting.md#response-by-limiter).

### Configuration

Change the limits in **Admin → Rate Limits** or with the [Admin Rate Limit API](./rate-limiting.md#admin-rate-limit-api). They are stored in the database, and those values win over the `RATE_LIMIT_*` environment variables: setting the variables in `.env` has no effect in a normal installation. See [Configuration](./rate-limiting.md#configuration).

### Practical Examples

**Testing rate limits:**
```bash
# Trigger the authentication limit (5 failed requests per 15 min)
# Without an allowed Origin, the answer is 403 and is not counted
for i in {1..6}; do
  curl -X POST http://localhost:3000/api/auth/login \
    -H "Origin: http://localhost:3000" \
    -H "Content-Type: application/json" \
    -d '{"username":"wrong","password":"wrong"}' \
    -w "\nStatus: %{http_code}\n"
done

# 6th request returns 429 Too Many Requests, without Retry-After
```

**Checking rate limit headers:**
```bash
# Make request and view headers
curl -I http://localhost:3000/api/movies

# Response includes:
# RateLimit-Policy: 100;w=900
# RateLimit-Limit: 100
# RateLimit-Remaining: 99
# RateLimit-Reset: 900  (seconds until reset)
```

---

## Endpoints

### Quick Reference

| Category | Endpoint | Method | Auth Required |
|----------|----------|--------|---------------|
| [Health](./health.md) | `/api/health` | GET | No |
| [Theaters](./theaters.md) | `/api/theaters` | GET | No |
| [Theaters](./theaters.md) | `/api/theaters/:id` | GET | No |
| [Theaters](./theaters.md) | `/api/theaters` | POST | `theaters:create` |
| [Theaters](./theaters.md) | `/api/theaters/:id` | PUT | `theaters:update` |
| [Theaters](./theaters.md) | `/api/theaters/:id` | DELETE | `theaters:delete` |
| [Movies](./movies.md) | `/api/movies` | GET | No |
| [Movies](./movies.md) | `/api/movies/:id` | GET | No |
| [Movies](./movies.md) | `/api/movies/search` | GET | No |
| [Auth](./auth.md) | `/api/auth/login` | POST | No |
| [Auth](./auth.md) | `/api/auth/change-password` | POST | Yes |
| [Scraper](./scraper.md) | `/api/scraper/trigger` | POST | `scraper:trigger` (or `scraper:trigger_single` for one theater) |
| [Scraper](./scraper.md) | `/api/scraper/status` | GET | Yes |
| [Scraper](./scraper.md) | `/api/scraper/progress` | GET (SSE) | No |
| [Reports](./reports.md) | `/api/reports` | GET | `reports:list` |
| [Reports](./reports.md) | `/api/reports/:id` | GET | `reports:view` |
| [Settings](./settings.md) | `/api/settings` | GET | No |
| [Settings](./settings.md) | `/api/settings/admin` | GET | `settings:read` |
| [Settings](./settings.md) | `/api/settings` | PUT | `settings:update` |
| [Settings](./settings.md) | `/api/settings/reset` | POST | `settings:reset` |
| [Settings](./settings.md) | `/api/settings/export` | POST | `settings:export` |
| [Settings](./settings.md) | `/api/settings/import` | POST | `settings:import` |
| [Settings](./settings.md) | `/api/theme.css` | GET | No |
| [Users](./users.md) | `/api/users` | GET | `users:list` |
| [Users](./users.md) | `/api/users/:id` | GET | `users:list` |
| [Users](./users.md) | `/api/users` | POST | `users:create` |
| [Users](./users.md) | `/api/users/:id/role` | PUT | `users:update` |
| [Users](./users.md) | `/api/users/:id/reset-password` | POST | `users:update` |
| [Users](./users.md) | `/api/users/:id` | DELETE | `users:delete` |
| [System](./system.md) | `/api/system/info` | GET | `system:info` |
| [System](./system.md) | `/api/system/health` | GET | `system:health` |
| [System](./system.md) | `/api/system/migrations` | GET | `system:migrations` |
| **Roles & Permissions Management** | | | |
| [Roles](./roles.md) | `/api/roles/permissions` | GET | `roles:list` |
| [Roles](./roles.md) | `/api/roles` | GET | `roles:list` |
| [Roles](./roles.md) | `/api/roles/:id` | GET | `roles:read` |
| [Roles](./roles.md) | `/api/roles` | POST | `roles:create` |
| [Roles](./roles.md) | `/api/roles/:id` | PUT | `roles:update` |
| [Roles](./roles.md) | `/api/roles/:id` | DELETE | `roles:delete` |
| [Roles](./roles.md) | `/api/roles/:id/permissions` | PUT | `roles:update` |

---

## Related Documentation

- [Health Check](./health.md) - Service health endpoint
- [Theaters API](./theaters.md) - Theater management
- [Movies API](./movies.md) - Movie data
- [Authentication](./auth.md) - Login, registration, password management
- [Scraper API](./scraper.md) - Trigger and monitor scraping
- [Reports API](./reports.md) - View scrape reports
- [Settings API](./settings.md) - Application settings management
- [Users API](./users.md) - User management (admin only)
- [System API](./system.md) - System information and health

---

[← Back to API Reference](./README.md)
