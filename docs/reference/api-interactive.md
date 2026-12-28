# Interactive API Reference

Explore the Allo-Scrapper REST API with full interactive documentation.

**Last updated:** March 18, 2026

---

## OpenAPI Specification

The Allo-Scrapper API is documented using the **OpenAPI 3.0 standard**. This enables interactive exploration, client SDK generation, and integration with tools like Swagger UI and Redocly.

**Specification File**: `docs/reference/openapi.yaml`

---

## Accessing the API Documentation

### Option 1: Swagger UI (Interactive)

View and test API endpoints in browser with live examples:

```bash
# Using SwaggerUI online (no setup needed)
https://editor.swagger.io/?url=https://raw.githubusercontent.com/phbassin/allo-scrapper/develop/docs/reference/openapi.yaml
```

**Features:**
- ✅ Interactive endpoint testing
- ✅ Live request/response examples
- ✅ Schema documentation with types
- ✅ Authentication testing with JWT tokens
- ✅ Try-it-out functionality (test endpoints from UI)

### Option 2: Local Swagger UI (Self-hosted)

Host Swagger UI locally for offline access:

**Docker:**
```bash
docker run -p 80:8080 \
  -e SWAGGER_JSON_URL=https://raw.githubusercontent.com/phbassin/allo-scrapper/develop/docs/reference/openapi.yaml \
  swaggerapi/swagger-ui
```

Then visit: http://localhost

**Docker Compose:**
```yaml
services:
  swagger-ui:
    image: swaggerapi/swagger-ui
    ports:
      - "8080:8080"
    environment:
      SWAGGER_JSON_URL: https://raw.githubusercontent.com/phbassin/allo-scrapper/develop/docs/reference/openapi.yaml
```

### Option 3: Redocly (Beautiful Documentation)

Generate beautiful static documentation:

```bash
# Online (no setup needed)
https://redocly.github.io/redoc/?url=https://raw.githubusercontent.com/phbassin/allo-scrapper/develop/docs/reference/openapi.yaml
```

**Features:**
- ✅ Beautiful responsive design
- ✅ Code examples in multiple languages
- ✅ Improved readability
- ✅ Mobile-friendly

---

## API Structure

The API is organized into **9 main resource groups**:

### 1. **Authentication** (`/auth`)
- `POST /auth/login` – User login
- `POST /auth/change-password` – Change password

### 2. **Theaters** (`/theaters`)
- `GET /theaters` – List theaters
- `POST /theaters` – Create theater
- `GET /theaters/{id}` – Get theater details
- `PUT /theaters/{id}` – Update theater
- `DELETE /theaters/{id}` – Delete theater

### 3. **Movies** (`/movies`)
- `GET /movies` – List movies
- `GET /movies/search?q=...` – Search movies
- `GET /movies/{id}` – Get movie details

### 4. **Scraper** (`/scraper`)
- `POST /scraper/trigger` – Trigger scraping job
- `GET /scraper/status` – Get scraper status

### 5. **Reports** (`/reports`)
- `GET /reports` – List scrape reports
- `GET /reports/{id}` – Get report details

### 6. **Settings** (`/settings`)
- `GET /settings` – Get public settings
- `GET /settings/admin` – Get full settings (admin only)
- `PUT /settings` – Update settings
- `POST /settings/reset` – Reset to defaults
- `POST /settings/export` – Export as JSON
- `POST /settings/import` – Import from JSON

### 7. **System** (`/system`)
- `GET /system/health` – Check system health
- `GET /system/info` – Get system information
- `GET /system/migrations` – View database migrations

### 8. **Roles** (`/roles`)
- `GET /roles` – List all roles
- `POST /roles` – Create role
- `GET /roles/{id}` – Get role details
- `PUT /roles/{id}` – Update role
- `DELETE /roles/{id}` – Delete role

### 9. **Users** (`/users`)
- `GET /users` – List users
- `POST /users` – Create user
- `GET /users/{id}` – Get user details
- `PUT /users/{id}/role` – Update user role
- `DELETE /users/{id}` – Delete user

---

## Quick Start

### 1. Authentication

All protected endpoints require a JWT token:

```bash
# Login (the Origin must be in ALLOWED_ORIGINS)
curl -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{
    "username": "admin",
    "password": "password123"
  }'

# Response:
{
  "success": true,
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "user": {
      "id": 1,
      "username": "admin",
      "role_name": "admin"
    }
  }
}
```

The login also sets a `csrf_token` cookie. Every write request (POST, PUT, DELETE) must send it back, as a cookie and in the `X-CSRF-Token` header, even with a Bearer token: see [Authentication API](./api/auth.md).

### 2. Use Token in Requests

```bash
# List theaters with authentication
curl http://localhost:3000/api/theaters \
  -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
```

### 3. Testing in Swagger UI

1. Click **"Authorize"** button (top right)
2. Paste your JWT token
3. All subsequent requests will include the token automatically
4. Click **"Try it out"** on any endpoint to test

---

## Code Examples

### JavaScript/Node.js

```typescript
const API_URL = 'http://localhost:3000/api';

// 1. Login
const loginRes = await fetch(`${API_URL}/auth/login`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    // Must be in ALLOWED_ORIGINS. A browser sets this header by itself
    'Origin': 'http://localhost:3000'
  },
  body: JSON.stringify({
    username: 'admin',
    password: 'password123'
  })
});

const { data: { token } } = await loginRes.json();

// Write requests must send back the CSRF token of the login
const csrf = loginRes.headers.getSetCookie()
  .find((cookie) => cookie.startsWith('csrf_token='))
  .split(';')[0].slice('csrf_token='.length);

// 2. List theaters
const theatersRes = await fetch(`${API_URL}/theaters`, {
  headers: { 'Authorization': `Bearer ${token}` }
});

const { data: theaters } = await theatersRes.json();
console.log(theaters);

// 3. Trigger scraping
const scrapeRes = await fetch(`${API_URL}/scraper/trigger`, {
  method: 'POST',
  headers: {
    'Authorization': `Bearer ${token}`,
    'Cookie': `csrf_token=${csrf}`,
    'X-CSRF-Token': csrf
  }
});

const { data: { reportId } } = await scrapeRes.json();
```

### Python

```python
import requests

API_URL = 'http://localhost:3000/api'

# Login (the Origin must be in ALLOWED_ORIGINS)
response = requests.post(
    f'{API_URL}/auth/login',
    headers={'Origin': 'http://localhost:3000'},
    json={'username': 'admin', 'password': 'password123'}
)
token = response.json()['data']['token']
csrf = response.cookies['csrf_token']

# List theaters
headers = {'Authorization': f'Bearer {token}'}
response = requests.get(f'{API_URL}/theaters', headers=headers)
theaters = response.json()['data']

# Trigger scraping: write requests must send back the CSRF token of the login
response = requests.post(
    f'{API_URL}/scraper/trigger',
    headers={**headers, 'Cookie': f'csrf_token={csrf}', 'X-CSRF-Token': csrf}
)
report_id = response.json()['data']['reportId']
```

### cURL

```bash
# Login: keep the session cookies and read the CSRF token (the Origin must be in ALLOWED_ORIGINS)
curl -c cookies.txt -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"password123"}'
CSRF=$(awk '$6 == "csrf_token" {print $7}' cookies.txt)

# Use the cookies in requests
curl -b cookies.txt http://localhost:3000/api/theaters

# Trigger scraping (write requests also need the CSRF token)
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF"
```

---

## Permissions & Authorization

All protected endpoints enforce role-based access control (RBAC). See the required permission in each endpoint's documentation.

**Common Permissions:**
- `theaters:read` – View theaters
- `theaters:create` – Add theaters
- `scraper:trigger` – Trigger scraping jobs
- `settings:read` – View settings
- `settings:update` – Modify settings
- `users:list` – View users
- `roles:*` – Manage roles

See `docs/reference/roles-and-permissions.md` for complete permission list.

---

## Error Responses

All endpoints return standard HTTP error codes and descriptive error messages:

```json
{
  "success": false,
  "error": "Permission denied"
}
```

**Common Status Codes:**
- `200` – Success
- `201` – Created
- `204` – No content
- `400` – Bad request
- `401` – Unauthorized (missing/invalid JWT)
- `403` – Forbidden (insufficient permissions)
- `404` – Not found
- `409` – Conflict (resource exists)
- `429` – Too many requests (rate limited)
- `500` – Server error

---

## Rate Limiting

The API enforces rate limits per endpoint group:

| Endpoint Group | Limit | Window |
|---|---|---|
| All endpoints together | 100 requests per IP | 15 minutes |
| Public endpoints | 100 requests per IP | 15 minutes |
| Protected endpoints | 60 requests per user | 15 minutes |
| Scraper endpoints | 10 requests per user | 15 minutes |

These are the default values. The other limits (login, user creation, health check) are in [Rate Limiting](./api/rate-limiting.md).

**Rate limit info in response headers** (`RateLimit-Reset` is in seconds):
```
RateLimit-Policy: 100;w=900
RateLimit-Limit: 100
RateLimit-Remaining: 87
RateLimit-Reset: 600
```

When rate limited, the API returns `429 Too Many Requests`, usually with a plain text body:
```
Too many requests, please try again later.
```

---

## API Versioning

The current API version is **3.0.0** (accessible at `/api` path).

**Version History:**
- **v3.0.0** – Current (RBAC, comprehensive permissions)
- **v2.1.0** – Previous (legacy role system)

All new development targets v3.0.0. Legacy v2.x endpoints are no longer supported.

---

## Pagination

Endpoints that return lists support pagination:

```bash
# Get page 2 with 25 items per page
curl http://localhost:3000/api/theaters?page=2&limit=25 \
  -H "Authorization: Bearer $TOKEN"

# Response includes pagination info:
{
  "theaters": [...],
  "total": 150,
  "page": 2,
  "limit": 25
}
```

**Default Pagination:**
- Default `limit`: 50
- Max `limit`: 100
- Default `page`: 1

---

## Filtering & Search

Some endpoints support filtering:

```bash
# Filter movies by theater
curl http://localhost:3000/api/movies?theater_id=c12345 \
  -H "Authorization: Bearer $TOKEN"

# Search movies
curl "http://localhost:3000/api/movies/search?q=dune" \
  -H "Authorization: Bearer $TOKEN"

# Search theaters
curl "http://localhost:3000/api/theaters?search=paris" \
  -H "Authorization: Bearer $TOKEN"
```

---

## Generating Client SDKs

The OpenAPI spec can be used to auto-generate client libraries for multiple languages:

```bash
# Generate JavaScript client
npx openapi-generator-cli generate -i docs/reference/openapi.yaml -g javascript -o ./generated/js-client

# Generate Python client
openapi-generator-cli generate -i docs/reference/openapi.yaml -g python -o ./generated/python-client

# Generate Go client
openapi-generator-cli generate -i docs/reference/openapi.yaml -g go -o ./generated/go-client
```

See [OpenAPI Generator](https://openapi-generator.tech/) for supported languages.

---

## Testing with Postman

Import the OpenAPI spec into Postman for integrated API testing:

1. Open **Postman**
2. Click **Import** (top left)
3. Select **Link** tab
4. Paste: `https://raw.githubusercontent.com/phbassin/allo-scrapper/develop/docs/reference/openapi.yaml`
5. Click **Import**

All endpoints will be pre-configured in Postman.

---

## Troubleshooting

### 401 Unauthorized

**Problem**: `{"error":"Unauthorized"}`

**Solutions:**
1. Check JWT token is valid (hasn't expired)
2. Re-login to get fresh token: `POST /auth/login`
3. Verify token is included in `Authorization: Bearer <token>` header

### 403 Forbidden

**Problem**: `{"error":"Forbidden","message":"You do not have permission"}`

**Solutions:**
1. Check user's role has required permission
2. See endpoint docs for required permission
3. Admin user can modify roles via `PUT /roles/{id}`

### 429 Too Many Requests

**Problem**: Rate limit exceeded

**Solutions:**
1. Wait for reset time (see the `Retry-After` header, when present)
2. Reduce request frequency
3. Contact admin to increase rate limits if needed

### 404 Not Found

**Problem**: Resource doesn't exist

**Solutions:**
1. Check resource ID is correct
2. Verify resource hasn't been deleted
3. List endpoint to see available resources

---

## Integration Examples

### Example 1: Scrape Theater Showtimes

```bash
#!/bin/bash
curl -s -o /dev/null -c cookies.txt -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"operator","password":"pass123"}'
CSRF=$(awk '$6 == "csrf_token" {print $7}' cookies.txt)

# Add theater
THEATER_ID=$(curl -s -b cookies.txt -X POST http://localhost:3000/api/theaters \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"id":"C0099","name":"My Theater","url":"https://www.allocine.fr/seance/salle_gen_csalle=C0099.html"}' | jq -r '.data.id')

# Trigger scraping of this theater
REPORT_ID=$(curl -s -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d "{\"theaterId\":\"$THEATER_ID\"}" | jq -r '.data.reportId')

# Check scraping result
sleep 10
curl -b cookies.txt http://localhost:3000/api/reports/$REPORT_ID | jq '.'
```

### Example 2: Export Settings Backup

```bash
curl -s -o /dev/null -c cookies.txt -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"pass123"}'
CSRF=$(awk '$6 == "csrf_token" {print $7}' cookies.txt)

# Export settings. Keep only "data": this is the format that the import expects
curl -b cookies.txt -X POST http://localhost:3000/api/settings/export \
  -H "X-CSRF-Token: $CSRF" \
  | jq '.data' > settings-backup-$(date +%Y%m%d).json

# Restore settings later
curl -b cookies.txt -X POST http://localhost:3000/api/settings/import \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d @settings-backup-20250318.json
```

---

## API Roadmap

**Planned Enhancements:**
- GraphQL endpoint (alongside REST)
- WebSocket support for real-time events
- Batch operation endpoints
- Advanced filtering DSL
- Caching headers (ETag, Cache-Control)
- Request/response compression

---

## Need Help?

- **Interactive Testing**: Use Swagger UI at https://editor.swagger.io
- **Report Issues**: [GitHub Issues](https://github.com/phbassin/allo-scrapper/issues)
- **Documentation**: [Full docs](../../README.md)
- **Discussions**: [GitHub Discussions](https://github.com/phbassin/allo-scrapper/discussions)

---

**OpenAPI Specification**: See `docs/reference/openapi.yaml` for complete details.

Last updated: **March 18, 2026**
