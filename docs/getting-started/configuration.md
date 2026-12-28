# Configuration

Environment variable reference for Allo-Scrapper.

## Table of Contents

- [How Configuration Works](#how-configuration-works)
- [Production Variables (.env.example)](#production-variables-envexample)
- [Development Overrides (.env.dev.example)](#development-overrides-envdevexample)
- [Monitoring Variables (.env.monitoring.example)](#monitoring-variables-envmonitoringexample)
- [Coolify Deployment (.env.coolify)](#coolify-deployment-envcoolify)
- [Internal Variables (Hardcoded in Compose)](#internal-variables-hardcoded-in-compose)
- [Configuration Examples](#configuration-examples)
- [Security Best Practices](#security-best-practices)
- [Troubleshooting Configuration](#troubleshooting-configuration)

---

## How Configuration Works

The project uses **4 environment files** for different purposes:

| File | Purpose | When to Use |
|------|---------|-------------|
| `.env.example` | Production template (4 variables) | Always copy to `.env` first |
| `.env.dev.example` | Development overrides | Append to `.env` for local dev |
| `.env.monitoring.example` | Observability stack vars | Only when running monitoring |
| `.env.coolify` | Coolify deployment template | Only for Coolify deployments |

**Key design principle:** Only secrets and deployment-specific values go in `.env`. Everything else is hardcoded in `docker-compose.yaml` so users don't need to configure it.

### Apply a Change

`docker compose restart` does not read `.env` or the compose files again. After a change, recreate the containers, with three precautions:

- **Use the same options as at the first start.** If you start the app with `-f` or `--env-file` options, give the same ones to **every** `docker compose` command in these guides. On a server set up with [`deploy/`](../../deploy/README.md#daily-operations), use its `dc` alias: a plain `docker compose up -d` would remove the HTTPS routing and publish port 3000 without encryption.
- **Save the first admin password before.** Recreating `ics-web` deletes its logs, the only place where [that password](./installation.md#1-log-in-as-admin) is written.
- **Expect an update to undo a change in `docker-compose.yaml`.** `scripts/deploy-update.sh` replaces this file: make the change again afterwards. `git pull` refuses to run instead: set the change aside, then put it back:

  ```bash
  git stash push docker-compose.yaml
  git pull origin main
  git stash pop
  ```

  If `git stash pop` reports a conflict, edit the file by hand to remove the `<<<<<<<`, `=======` and `>>>>>>>` marks, then finish, or the next update is blocked:

  ```bash
  git restore --staged docker-compose.yaml
  git stash drop
  ```

Then:

```bash
docker compose up -d
```

If you start the server or the scraper by hand, copy `.env` to their folders again, then restart them (see [Development Setup](../guides/development/setup.md#3-manual-start-only-copy-it-for-the-server-and-the-scraper)).

---

## Production Variables (.env.example)

Copy to `.env` and fill in:

```bash
cp .env.example .env
```

These are the **only 4 variables** you need for production:

### `IMAGE_TAG`
- **Default**: `stable`
- **Values**: `stable`, `latest`, or a specific version like `v4.2.0`
- **Notes**: Determines which Docker image tag is pulled from GHCR. Use `stable` for production.

### `POSTGRES_PASSWORD`
- **Required**: Yes
- **Generate**: `openssl rand -hex 32`
- **Notes**: Password for the PostgreSQL container. It is set when the database is created: changing it in `.env` later does not change it in PostgreSQL.

### `JWT_SECRET`
- **Required**: Yes (server refuses to start without it)
- **Minimum**: 32 characters
- **Generate**: `openssl rand -hex 64`, then paste the output after `JWT_SECRET=`, on one line. `.env` is not a shell script: a `$(...)` command in it is not run.
- **Notes**: Never commit this to version control. Must be unique per deployment.

### `ALLOWED_ORIGINS`
- **Default**: `http://localhost:3000`
- **Example**: `https://my-app.xyz,https://www.my-app.xyz`
- **Notes**: Comma-separated CORS origins. Add every domain/browser origin that accesses the app.

### Scrape schedules (not an environment variable)
- Automatic scrapes follow the **schedules managed in the admin** (Admin → Schedules), stored in the `scrape_schedules` table. The default one runs every Wednesday at 03:00 (`0 3 * * 3`).
- **Format**: Standard cron expression (minute hour dayOfMonth month dayOfWeek), in the `TZ` timezone. Use [crontab.guru](https://crontab.guru/) to build expressions.
- The cron scraper applies a change at once, and re-reads the schedules every 5 minutes to catch any change it missed. To change that period, set `SCHEDULE_RECONCILE_INTERVAL_SECONDS` (seconds) in the `environment:` of `ics-scraper-cron` in `docker-compose.yaml`, **not in `.env`**: compose does not pass it through, like the other [internal variables](#internal-variables-hardcoded-in-compose). On Kubernetes, set it in `deploy/k8s/app.env`.
- Older setups set `SCRAPE_CRON_SCHEDULE` / `CRON_SCHEDULE`: they were ignored and can be deleted from `.env`.

### `COOKIE_SECURE`
- **Default**: `true`
- **Valid values**: `true`, `false`
- **Notes**: 
  - Set to `true` for **production** (HTTPS) — prevents CSRF tokens and session cookies from being sent over unencrypted HTTP.
  - Set to `false` for **development** (HTTP-only, no TLS) — allows cookies to work over HTTP. The browser will otherwise silently reject cookies with the `Secure` flag and all non-login API calls return 403 "CSRF token missing or invalid".
  - With `true`, the login over plain HTTP only works at `http://localhost`. For `http://<LAN IP>:3000`, see [Accessing from Another Machine](../guides/deployment/networking.md#accessing-from-another-machine).
  - **Development shortcut**: `cat .env.example .env.dev.example > .env` automatically sets this to `false`.

### `TRUST_PROXY`
- **Default**: `false` (`X-Forwarded-For` is ignored)
- **Valid values**: `true`, `false`, a hop count (e.g. `1`), or a comma-separated list of IPs, CIDRs and the keywords `loopback`, `linklocal`, `uniquelocal`
- **Notes**:
  - Tells the server which proxies it may believe when they send `X-Forwarded-For`. The resulting client IP keys every IP-based rate limit, including login.
  - Leave it unset if clients reach port 3000 directly. Behind one reverse proxy, set it to `1` and keep port 3000 reachable only by that proxy. See [Reverse Proxies and Client IPs](../guides/deployment/networking.md#reverse-proxies-and-client-ips).
  - Behind a proxy with it unset, every client shares the proxy's IP in the rate limits. The server logs a warning the first time it ignores an `X-Forwarded-For` header.
  - An invalid value stops the server at startup.

### `LOGIN_THROTTLE_IP_MAX` and `LOGIN_THROTTLE_ACCOUNT_MAX`
- **Defaults**: `5` and `50`
- **Valid values**: a whole number, 1 or more. Any other value is ignored and the default applies.
- **Notes**:
  - `LOGIN_THROTTLE_IP_MAX`: failed logins on one account from one IP before a delay of 1 minute, which doubles with each new failure up to 15 minutes.
  - `LOGIN_THROTTLE_ACCOUNT_MAX`: failed logins per hour on one account from all IPs together. Reaching it blocks the real user too until the hour ends, so keep it well above the first one.
  - These are environment variables only: they are not in Admin → Rate Limits. See [Login throttle](../reference/api/rate-limiting.md#login-throttle-per-account).

---

## Development Overrides (.env.dev.example)

For local development, append dev overrides to your `.env`:

```bash
cat .env.example .env.dev.example > .env
```

This adds variables needed for development mode (`docker-compose.dev.yml`):

### Database (local PostgreSQL)
| Variable | Default |
|----------|---------|
| `POSTGRES_HOST` | `localhost` |
| `POSTGRES_PORT` | `5432` |
| `POSTGRES_DB` | `ics` |
| `POSTGRES_USER` | `postgres` |

### Dev Server
| Variable | Default |
|----------|---------|
| `SERVER_PORT` | `3000` |
| `CLIENT_PORT` | `5173` |
| `REDIS_PORT` | `6379` |
| `NODE_ENV` | `development` |

### App Defaults
| Variable | Default |
|----------|---------|
| `TZ` | `Europe/Paris` |
| `LOG_LEVEL` | `info` |
| `JWT_EXPIRES_IN` | `24h` |
| `PORT` | `3000` |

### Scraper
| Variable | Default |
|----------|---------|
| `SCRAPE_MODE` | `weekly` |
| `SCRAPE_DAYS` | `7` |
| `SCRAPE_THEATER_DELAY_MS` | `3000` |
| `SCRAPE_MOVIE_DELAY_MS` | `500` |
| `SCRAPER_CONCURRENCY` | `2` |
| `SCRAPE_DELAY_MS` | `1000` |

### Advanced (commented out by default)
- `AUTO_MIGRATE`, `REFRESH_TOKEN_EXPIRY`, `REDIS_URL`, `APP_NAME`

---

## Monitoring Variables (.env.monitoring.example)

Only needed when running the observability stack with `docker-compose.monitoring.yml`:

```bash
cp .env.monitoring.example .env.monitoring
docker compose --env-file .env --env-file .env.monitoring \
  -f docker-compose.yaml -f docker-compose.monitoring.yml up -d
```

| Variable | Default | Description |
|----------|---------|-------------|
| `OTEL_ENABLED` | `false` | Enable OpenTelemetry tracing (set to `true` only when Tempo is running) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://ics-tempo:4317` | OTLP gRPC endpoint for Tempo |
| `GRAFANA_ADMIN_USER` | `admin` | Grafana admin username |
| `GRAFANA_ADMIN_PASSWORD` | `admin` | Grafana admin password (change in production) |

Alternatively, append these variables directly to your main `.env` file.

---

## Coolify Deployment (.env.coolify)

Template for Coolify deployments with the 4 essential variables:

```
IMAGE_TAG=stable
POSTGRES_PASSWORD=your-secure-password
JWT_SECRET=<output of: openssl rand -hex 64>
ALLOWED_ORIGINS=https://your-domain.coolify.io
```

---

## Internal Variables (Hardcoded in Compose)

The following variables are **hardcoded** inside `docker-compose.yaml` and do **not** need to be set in `.env`. They are listed here for reference:

| Variable | Value | Service |
|----------|-------|---------|
| `NODE_ENV` | `production` (the only one here, with `JWT_EXPIRES_IN`, that `.env` can change) | All |
| `POSTGRES_HOST` | `ics-db` | ics-web, ics-scraper, ics-scraper-cron |
| `POSTGRES_PORT` | `5432` | ics-web, ics-scraper, ics-scraper-cron |
| `POSTGRES_DB` | `ics` | ics-web, ics-scraper, ics-scraper-cron |
| `POSTGRES_USER` | `postgres` | ics-web, ics-scraper, ics-scraper-cron |
| `PORT` | `3000` | ics-web |
| `REDIS_URL` | `redis://ics-redis:6379` | ics-web, ics-scraper, ics-scraper-cron |
| `AUTO_MIGRATE` | `true` | ics-web |
| `LOG_LEVEL` | `info` | All |
| `TZ` | `Europe/Paris` | All |
| `JWT_EXPIRES_IN` | `15m` | ics-web |
| `RUN_MODE` | `consumer` / `cron` | ics-scraper / ics-scraper-cron |
| `SCRAPE_MODE` | `from_today_limited` / `weekly` | ics-scraper / ics-scraper-cron |
| `SCRAPE_DAYS` | `7` | ics-scraper, ics-scraper-cron |

To override any of these, edit `docker-compose.yaml` directly.

`SCHEDULE_RECONCILE_INTERVAL_SECONDS` (`ics-scraper-cron`, default `300` seconds) is not set there; add it to that service's `environment:` the same way to change how often the schedules are re-read.

---

## Configuration Examples

### Production (Docker)

In `.env`, only 4 variables are needed:

```
IMAGE_TAG=stable
POSTGRES_PASSWORD=my-strong-password
JWT_SECRET=<output of: openssl rand -hex 64>
ALLOWED_ORIGINS=https://theater.example.com
```

```bash
docker compose up -d
```

### Production + Monitoring (Docker)

Keep the `.env` above, and create `.env.monitoring`:

```
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://ics-tempo:4317
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=my-grafana-password
```

```bash
docker compose --env-file .env --env-file .env.monitoring \
  -f docker-compose.yaml -f docker-compose.monitoring.yml up -d
```

### Development (Local)

```bash
# Append dev overrides to production template
cat .env.example .env.dev.example > .env
```

In `.env`, set the secrets:

```
POSTGRES_PASSWORD=yourpassword
JWT_SECRET=<output of: openssl rand -hex 64>
```

```bash
# Starts db, redis, server and client; the scraper is not included
npm run dev
```

### LAN Access

```bash
# .env — add LAN IPs to ALLOWED_ORIGINS
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000
```

---

## Security Best Practices

### 1. Generate Strong JWT Secret

```bash
openssl rand -hex 64
```

### 2. Use Strong Database Password

```bash
openssl rand -hex 32
```

### 3. Protect .env File

```bash
chmod 600 .env
```

### 4. Limit CORS Origins

```bash
# Only allow specific origins
ALLOWED_ORIGINS=https://theater.example.com,https://www.theater.example.com

# Never use wildcards in production
# BAD: ALLOWED_ORIGINS=*
```

### 5. Use HTTPS in Production

```bash
ALLOWED_ORIGINS=https://theater.example.com  # Good
# ALLOWED_ORIGINS=http://theater.example.com  # Bad
```

---

## Troubleshooting Configuration

### Database Connection Errors

**Error**: `ECONNREFUSED` or `connection refused`

**Solution**: In Docker, `POSTGRES_HOST` is hardcoded to `ics-db` — no configuration needed. For local dev, ensure `.env.dev.example` overrides are applied.

### CORS Errors in Browser

**Error**: `blocked by CORS policy`

**Solution**: Add your origin to `ALLOWED_ORIGINS` in `.env`, then [apply the change](#apply-a-change):
```
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:5173,http://192.168.1.100:3000
```

### JWT Authentication Failing

**Error**: `invalid signature` or `jwt malformed`

**Solution**: Ensure `JWT_SECRET` is set in `.env` and at least 32 characters. To replace it, [generate a new value](#jwt_secret), paste it into `.env`, then [apply the change](#apply-a-change).

### Environment Variables Not Loading

**Docker variables not loading:**
- Check `.env` is in project root
- Run `docker compose config` to see resolved variables
- [Apply the change](#apply-a-change): a `docker compose restart` does not read `.env` again

### Cron Schedule Not Working

**Scraping not happening:**
- Verify cron expression at [crontab.guru](https://crontab.guru/)
- Check logs: `docker compose logs ics-scraper-cron`

---

## Related Documentation

- [Quick Start](./quick-start.md) - Get running quickly
- [Installation](./installation.md) - Installation methods
- [Production Deployment](../guides/deployment/production.md) - Production setup
- [Monitoring](../guides/deployment/monitoring.md) - Observability stack
- [Docker Setup](../guides/deployment/docker.md) - Docker management

---

[← Back to Getting Started](./README.md) | [← Previous: Installation](./installation.md)
