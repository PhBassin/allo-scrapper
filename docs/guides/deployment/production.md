# Production Deployment

Complete guide for deploying Allo-Scrapper to production using Docker.

Deploying to Kubernetes (k3s, k3d, kind, a managed cluster) instead? Use the
Kustomize template in [`deploy/k8s/`](../../../deploy/k8s/README.md): bootstrap,
update, rollback, TLS, `TRUST_PROXY` and `ALLOWED_ORIGINS` are covered there.

## Table of Contents

- [Prerequisites](#prerequisites)
- [Initial Setup](#initial-setup)
- [Deployment](#deployment)
- [Environment Configuration](#environment-configuration)
- [Rate Limiting Configuration](#rate-limiting-configuration)
- [JWT Secret Configuration](#jwt-secret-configuration)
- [Database Management](#database-management)
- [Monitoring & Maintenance](#monitoring--maintenance)
- [Updating the Application](#updating-the-application)
- [Security Recommendations](#security-recommendations)
- [Troubleshooting](#troubleshooting)

---

## Prerequisites

### System Requirements

**Minimum:**
- **OS**: Linux (Ubuntu 20.04+) or macOS
- **Docker**: 24.0+ with Docker Compose plugin
- **RAM**: 2GB
- **Disk Space**: 2GB for Docker images + database storage
- **Network**: Internet access for pulling images and scraping

**Recommended:**
- **OS**: Ubuntu 22.04 LTS or Debian 12
- **RAM**: 4GB
- **Disk Space**: 20GB (for database growth and backups)
- **CPU**: 4 cores

### Install Docker

**Ubuntu/Debian:**
```bash
# Install Docker
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh

# Add user to docker group (optional, avoids sudo)
sudo usermod -aG docker $USER
newgrp docker

# Install Docker Compose plugin (if not included)
sudo apt-get update
sudo apt-get install docker-compose-plugin

# Verify installation
docker --version
docker compose version
```

**Other platforms:** See [Installation Guide](../../getting-started/installation.md)

---

## Initial Setup

### 1. Get the Files

```bash
# Clone the `main` branch: its compose file matches the `stable` images
cd ~
git clone --branch main https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper
```

Run all the commands of this guide from this folder. It also holds the update and backup scripts.

### 2. Configure Environment

```bash
# Copy example environment file (4 variables only)
cp .env.example .env

# Generate the two secrets, to paste into .env
openssl rand -hex 32   # → POSTGRES_PASSWORD
openssl rand -hex 64   # → JWT_SECRET

# Edit configuration
nano .env
```

**Required production settings:**

```
# Docker image tag
IMAGE_TAG=stable

# Database password
POSTGRES_PASSWORD=<STRONG_PASSWORD_HERE>  # REQUIRED

# JWT signing key
JWT_SECRET=<output of: openssl rand -hex 64>  # REQUIRED, min 32 chars

# CORS allowed origins
ALLOWED_ORIGINS=https://theater.example.com
```

Scrape schedules are not set here: they are managed in the admin (see [Cron Scheduling](#cron-scheduling)).

**Most other variables** (POSTGRES_HOST, PORT, TZ, LOG_LEVEL, AUTO_MIGRATE, etc.) are **hardcoded** in `docker-compose.yaml`. You do not need to set them in `.env`.

To override any hardcoded variable, edit `docker-compose.yaml` directly.

See [Configuration Guide](../../getting-started/configuration.md) for complete reference.

---

## Deployment

### Pull Pre-built Images

Images are automatically built and pushed to GitHub Container Registry on every release.

**Tag strategy:**
- **`:stable`** - Production-ready builds from `main` branch (**use this**)
- **`:latest`** - Development builds from `develop` (may be unstable)

```bash
# Pull stable (production-ready) image
docker pull ghcr.io/phbassin/allo-scrapper:stable

# Start services
docker compose up -d
```

### Verify Deployment

```bash
# Check container status
docker compose ps

# Expected output:
# NAME         STATUS          PORTS
# ics-db       Up (healthy)    0.0.0.0:5432->5432/tcp
# ics-web      Up (healthy)    0.0.0.0:3000->3000/tcp

# Check logs
docker compose logs -f ics-web

# Test API health endpoint
curl http://localhost:3000/api/health

# Expected: {"success":true,"data":{"status":"healthy",...}}
```

### Database Initialization

The database schema is **automatically initialized** on first startup. The `admin` user is created too, with a random password logged once: see [Log In as Admin](../../getting-started/installation.md#1-log-in-as-admin).

Verify tables were created:
```bash
docker compose exec ics-db psql -U postgres -d ics -c "\dt"
```

Expected output:
```
              List of relations
 Schema |      Name       | Type  |  Owner
--------+-----------------+-------+----------
 public | theaters         | table | postgres
 public | movies           | table | postgres
 public | scrape_sessions | table | postgres
 public | showtimes       | table | postgres
 public | users           | table | postgres
 public | app_settings    | table | postgres
```

**Note:** The database keeps the `POSTGRES_PASSWORD` of its first start. If you changed it in `.env` and `ics-web` cannot connect any more, put the first one back and [apply the change](../../getting-started/configuration.md#apply-a-change). Your data is kept.

---

## Environment Configuration

### Port Configuration

Only port 3000 (API and frontend) is published. PostgreSQL and Redis can only be reached from the other containers.

To change it, edit `docker-compose.yaml`, under `ics-web`: `"8080:3000"` serves the app on port 8080. Set `ALLOWED_ORIGINS` in `.env` to the new address, then [apply the change](../../getting-started/configuration.md#apply-a-change); the same section says how to keep this port after an update.

### CORS Configuration

CORS must include **every origin** the browser uses to access the app.

**Local access only:**
```bash
ALLOWED_ORIGINS=http://localhost:3000
```

**LAN access (home network):**
```bash
# Find server IP: hostname -I or ip addr show
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000
```

**Production with domain:**
```bash
ALLOWED_ORIGINS=https://theater.example.com,https://www.theater.example.com
```

Then, after reading [Apply a Change](../../getting-started/configuration.md#apply-a-change) (`deploy/` servers, first admin password), recreate the container:

```bash
docker compose up -d ics-web
```

See [Networking Guide](./networking.md) for detailed LAN setup.

### Cron Scheduling

Automated scraping follows the schedules managed in the admin (**Admin → Schedules**), stored in the `scrape_schedules` table. Each schedule is a cron expression, for example:

| Expression | Meaning |
|---|---|
| `0 3 * * 3` | Every Wednesday at 3 AM (the default schedule) |
| `0 3 * * *` | Daily at 3 AM |
| `0 */6 * * *` | Every 6 hours |

Use [crontab.guru](https://crontab.guru/) to build expressions. The cron scraper (`ics-scraper-cron`) applies a change at once and re-reads all schedules every `SCHEDULE_RECONCILE_INTERVAL_SECONDS` (default 300). If the database is not ready when it starts, it retries until it is.

**Timezone:**
```bash
TZ=Europe/Paris        # Match your local timezone
TZ=America/New_York
TZ=Asia/Tokyo
```

---

## Rate Limiting Configuration

Allo-Scrapper implements comprehensive rate limiting to protect against abuse. Change the limits in **Admin → Rate Limits**: they are stored in the database and apply without a restart.

### Rate Limit Variables

The server also reads the variables below, but **the values in the database win**. A migration stores the default limits there, so the variables only apply if those values are missing or cannot be read, which does not happen in a normal installation. `docker-compose.yaml` does not pass these variables to `ics-web`: setting them in `.env` has no effect.

```bash
# Window shared by all limits, except user creation and health check
RATE_LIMIT_WINDOW_MS=900000             # 15 minutes (default)

# Authentication endpoints (login, session refresh, password change)
RATE_LIMIT_AUTH_MAX=5                   # Max 5 failed requests per window (default)

# User creation (stricter, with its own window)
RATE_LIMIT_REGISTER_WINDOW_MS=3600000   # 1 hour (default)
RATE_LIMIT_REGISTER_MAX=3               # Max 3 requests per window (default)

# Protected endpoints (authenticated users)
RATE_LIMIT_PROTECTED_MAX=60             # Max 60 requests per window (default)

# Public API endpoints
RATE_LIMIT_PUBLIC_MAX=100               # Max 100 requests per window (default)

# Scraper endpoints
RATE_LIMIT_SCRAPER_MAX=10               # Max 10 requests per window (default)

# All /api/* requests except health checks, on top of the limits above
RATE_LIMIT_GENERAL_MAX=100              # Max 100 requests per window (default)

# Health check endpoint (with its own window)
RATE_LIMIT_HEALTH_WINDOW_MS=60000       # 1 minute (default)
RATE_LIMIT_HEALTH_MAX=10                # Max 10 requests per window (default)
```

See the [rate limiting reference](../../reference/api/rate-limiting.md) for the endpoints behind each limit.

### Production Recommendations

- **Keep defaults** for most deployments
- **Reduce limits** if experiencing abuse
- **Increase protected limits** for high-traffic authenticated applications
- **Monitor** rate limit hits: requests answered `429` in the access log of `ics-web`
- **Check `TRUST_PROXY`**: limits are keyed on the client IP, which comes from `X-Forwarded-For` only when the request arrives from a trusted proxy. See [Reverse Proxies and Client IPs](./networking.md#reverse-proxies-and-client-ips).

All rate limits use the `express-rate-limit` middleware with in-memory storage. For distributed deployments, consider implementing Redis-based rate limiting.

---

## JWT Secret Configuration

⚠️ **CRITICAL**: JWT secret is **required** for production authentication.

### Generate Secure Secret

```bash
# Prints one line of 128 characters
openssl rand -hex 64
```

### Add to Environment

In `.env`, paste the generated value:

```
JWT_SECRET=<generated value>
```

### Apply the Change

After reading [Apply a Change](../../getting-started/configuration.md#apply-a-change) (`deploy/` servers, first admin password), recreate the container:

```bash
docker compose up -d ics-web
```

### Verify Authentication

Open the app and log in (first start: see [Log In as Admin](../../getting-started/installation.md#1-log-in-as-admin)).

### Security Best Practices

1. **Never commit JWT secret to version control**
   ```bash
   # Ensure .env is in .gitignore
   echo ".env" >> .gitignore
   ```

2. **Use different secrets for each environment**
   - Development: One secret
   - Staging: Different secret
   - Production: Different secret

3. **Rotate secrets periodically**
   - Generate new secret
   - Update `.env`
   - [Apply the change](../../getting-started/configuration.md#apply-a-change)
   - Access tokens signed with the old secret are rejected; the web client refreshes them silently (refresh tokens are not signed with `JWT_SECRET`). Use `JWT_PREVIOUS_SECRETS` to keep accepting old tokens during the rollover

4. **Protect .env file**
   ```bash
   chmod 600 .env
   ```

### JWT Secret Rotation

[Generate a new secret](#generate-secure-secret), replace `JWT_SECRET` in `.env`, then [apply the change](#apply-the-change). Old access tokens are rejected; the web client refreshes them silently.

### Troubleshooting JWT

**Issue**: "jwt malformed" or "invalid signature" errors

**Solution**:
1. Verify `JWT_SECRET` is set in `.env`
2. Ensure no extra spaces/quotes around the secret
3. [Apply the change](../../getting-started/configuration.md#apply-a-change)
4. Re-login to get new token

**Issue**: Token expires too quickly

**Solution**: Access tokens expire after `JWT_EXPIRES_IN` (default `15m`) but are renewed silently with the refresh-token cookie, so users are only sent to the login page when the refresh token expires (`REFRESH_TOKEN_EXPIRY`, default `7d`) or is revoked (password change or reset). To keep users logged in longer, raise `REFRESH_TOKEN_EXPIRY`, not `JWT_EXPIRES_IN`.

---

## Database Management

### Run Migrations

Migrations run automatically when the server starts. To run the pending ones again, restart it:

```bash
docker compose restart ics-web
docker compose logs ics-web | grep -i migration
```

### Access Database Shell

```bash
# PostgreSQL shell
docker compose exec ics-db psql -U postgres -d ics

# Inside psql:
\dt          # List tables
\d theaters   # Describe theaters table
SELECT * FROM theaters;
\q           # Quit
```

### Inspect Data

```bash
# Count records
docker compose exec ics-db psql -U postgres -d ics \
  -c "SELECT 
        (SELECT COUNT(*) FROM theaters) as theaters,
        (SELECT COUNT(*) FROM movies) as movies,
        (SELECT COUNT(*) FROM showtimes) as showtimes;"

# Recent scrapes
docker compose exec ics-db psql -U postgres -d ics \
  -c "SELECT * FROM scrape_sessions ORDER BY started_at DESC LIMIT 5;"
```

### Reset Database

⚠️ **Warning**: This deletes all data!

```bash
# Find the volume name: it starts with the name of the project folder
docker volume ls | grep postgres-data

# Stop services
docker compose down

# Remove postgres data (DESTROYS ALL DATA)
docker volume rm allo-scrapper_postgres-data

# Restart fresh
docker compose up -d
```

### Database Backup

**Volume Information:**
- **Volume name**: `allo-scrapper_postgres-data`
- **Location**: Docker volume (managed by Docker, not a bind mount)

**Manual backup:**
```bash
# Create backup directory
mkdir -p backups

# Backup database volume
docker run --rm \
  -v allo-scrapper_postgres-data:/data \
  -v $(pwd)/backups:/backup \
  alpine tar czf /backup/postgres-$(date +%Y%m%d-%H%M%S).tar.gz -C /data .
```

**SQL dump backup:**
```bash
# Create SQL dump
docker compose exec ics-db pg_dump -U postgres -d ics > backups/ics_backup_$(date +%Y%m%d_%H%M%S).sql
```

**Restore from backup:**
```bash
# Stop services
docker compose down

# Remove current volume
docker volume rm allo-scrapper_postgres-data

# Restore volume from tar.gz
docker run --rm \
  -v allo-scrapper_postgres-data:/data \
  -v $(pwd)/backups:/backup \
  alpine tar xzf /backup/postgres-YYYYMMDD-HHMMSS.tar.gz -C /data

# Start services
docker compose up -d
```

---

## Monitoring & Maintenance

### Health Checks

```bash
# API health
curl http://localhost:3000/api/health

# Container health
docker compose ps

# Database health
docker compose exec ics-db pg_isready -U postgres
```

### View Logs

```bash
# All services
docker compose logs

# Specific service
docker compose logs ics-web
docker compose logs ics-db

# Follow logs (live)
docker compose logs -f ics-web

# Last 100 lines
docker compose logs --tail=100 ics-web

# Filter by time
docker compose logs --since=1h ics-web
```

### Resource Monitoring

```bash
# Container resource usage
docker stats

# Disk usage
docker system df

# Clean up unused resources
docker system prune -a
```

### Manual Scraping

Log in, open **Admin → Theaters** and click **Scraper tous les cinémas**.

### Enable Full Monitoring Stack

For production monitoring with Prometheus, Grafana, Loki, and Tempo:

```bash
# Start with monitoring profile
docker compose --env-file .env --env-file .env.monitoring -f docker-compose.yaml -f docker-compose.monitoring.yml up -d
```

See [Monitoring Guide](./monitoring.md) for complete setup.

---

## Updating the Application

### Pre-Update Checklist

1. ✅ **Create database backup**
   ```bash
   ./scripts/backup-production.sh --host localhost --user postgres
   ```

2. ✅ **Check release notes**
   - Review [CHANGELOG.md](../../project/changelog.md)
   - Note any breaking changes or migration requirements

3. ✅ **Verify current version**
   ```bash
   curl http://localhost:3000/api/version
   ```

### Update Procedure

A release can change `docker-compose.yaml` as well as the image: a new
environment variable, a changed default, a new service. Pulling the image
(by hand or with Watchtower) does **not** bring those changes, because a
container keeps the config it was created with. So an update has two steps:
install the release's compose file, then the release's image.

```bash
# 1. Install the compose file of the release (replace v4.10.0 by the release tag).
#    --dry-run shows the diff, the variables it references for the first time
#    and the services it would recreate, without changing anything.
./scripts/deploy-update.sh --dry-run v4.10.0
./scripts/deploy-update.sh v4.10.0

# 2. Pull the new images and recreate the containers that use them
docker compose pull
docker compose up -d

# 3. Check logs for errors
docker compose logs -f ics-web

# 4. Verify health
curl http://localhost:3000/api/health
```

If the script lists a variable as required and not set in `.env`, add it to
`.env` first and run it again: it refuses to install a config that does not
validate. The previous compose file is kept in `.compose-backup/<timestamp>/`.
The release PR lists the new or changed env vars and compose changes.

With the Traefik + Watchtower overlay, step 2 is done by Watchtower; run
step 1 on each release (see [`deploy/README.md`](../../../deploy/README.md#update-to-a-new-release)).

### Database Migrations

Migrations run automatically on startup. Monitor logs:

```bash
docker compose logs ics-web | grep migration
```

#### Update that brings migration 028

This applies once, when the update brings
`migrations/028_partial_scrape_attempts.sql` to a database that does not have
it yet.

The new scrapers write two columns that this migration adds, and they do not
wait for `ics-web` to apply it. A scrape that runs in between saves its movies
and showtimes, but its attempts cannot be updated: they stay `pending`, which
a Resume does not pick up, and the report can end `failed` with nothing to
resume. If that happens, start a new scrape once `ics-web` is healthy.

The same applies to `migrations/029_queued_reports_and_heartbeat.sql`, which
ships with it. Without it, a cron run cannot create its report, so it does not
scrape at all, and the heartbeats of the other runs fail.

So migrate before the new scrapers start. Wait until the GitHub release is
published: it comes after its images, and `pull` could bring the old ones until
then. Do it when no report is « En cours » in the admin: stopping a scraper cuts
its run. Replace step 2 of the [update procedure](#update-procedure) by:

```bash
docker compose stop ics-scraper ics-scraper-cron
docker compose pull
docker compose up -d --wait ics-web   # returns once ics-web is healthy
docker compose exec ics-db psql -U postgres -d ics -tAc "SELECT version FROM schema_migrations WHERE version ~ '^02[89]' ORDER BY version"
```

The last command must print `028_partial_scrape_attempts.sql` and
`029_queued_reports_and_heartbeat.sql`. If it does not print both, the new image
was not there yet: start again from `pull`. If `--wait`
fails, read `docker compose logs ics-web`. In both cases, leave the scrapers
stopped. Once both migrations are there, start them:

```bash
docker compose up -d
```

If `.env` pins `IMAGE_TAG` to a version, change it after step 1, not before:
step 1 would otherwise recreate the scrapers with the new image.

**With Watchtower**, which replaces all the images on its own, stop it **before
the release PR is merged** (the images come out before the GitHub release), and
again right after step 1 (which starts it again if its config changed):

```bash
docker compose -f docker-compose.yaml -f deploy/docker-compose.prod.yml --env-file .env stop watchtower
```

Then run the commands above with the same `-f` and `--env-file` options; the
last one starts Watchtower again. If Watchtower has already replaced the images,
nothing is broken: check that `ics-web` is healthy, and start a new scrape if a
report was affected.

### Rollback if Needed

```bash
# 1. Stop services
docker compose down

# 2. Restore database from backup
./scripts/restore-production.sh --file backups/ics_backup_YYYYMMDD_HHMMSS.sql

# 3. Use previous image version
docker pull ghcr.io/phbassin/allo-scrapper:<previous-tag>

# 4. Update docker-compose.yaml to pin version
#    (if the update installed a new compose file, start from the previous one,
#    saved by deploy-update.sh in .compose-backup/<timestamp>/)
# image: ghcr.io/phbassin/allo-scrapper:<previous-tag>

# 5. Restart
docker compose up -d
```

### Zero-Downtime Updates

For critical production environments:

1. Set up a staging environment
2. Test updates there first
3. Use blue-green deployment or Docker Swarm
4. Consider using a load balancer

---

## Security Recommendations

### Production Security Checklist

**Environment Security:**
- [ ] Strong `POSTGRES_PASSWORD` set
- [ ] `JWT_SECRET` generated with `openssl rand -hex 64`
- [ ] `NODE_ENV` and `COOKIE_SECURE` removed from `.env`, or set to `production` and `true` (the defaults)
- [ ] `.env` file has restrictive permissions (`chmod 600`)
- [ ] `.env` in `.gitignore`

**Network Security:**
- [ ] HTTPS enabled (see below)
- [ ] `ALLOWED_ORIGINS` limited to your domains (no wildcards)
- [ ] `TRUST_PROXY` matches your setup: unset without a reverse proxy, the number of proxies (e.g. `1`) behind one (see [Networking](./networking.md#reverse-proxies-and-client-ips))
- [ ] Firewall configured (see below)
- [ ] Database port (5432) not exposed externally

**Application Security:**
- [ ] First admin password (written to the logs) changed
- [ ] Automated backups configured
- [ ] Log level set to `warn` or `error`
- [ ] Security updates applied regularly

### HTTPS/SSL Setup

If you tested the app over plain HTTP, first remove `NODE_ENV=development` and `COOKIE_SECURE=false` from `.env` and [apply the change](../../getting-started/configuration.md#apply-a-change).

Your domain must already point to the server, with ports 80 and 443 open (see [Port Forwarding](./networking.md#port-forwarding-internet-access) behind a router).

**Recommended: Traefik**

Follow [`deploy/`](../../../deploy/README.md): it includes the reverse proxy, the certificate and its renewal. If the app is already installed, [move it](../../../deploy/README.md#move-an-existing-installation) instead of installing again.

**Option 1: Nginx on the host, with Let's Encrypt**

1. In `.env`, set the address of the app, and let the server read client IPs from nginx:

   ```
   ALLOWED_ORIGINS=https://theater.example.com
   TRUST_PROXY=1
   ```

2. In `docker-compose.yaml`, under `ics-web`, keep port 3000 reachable only by nginx:

   ```yaml
       ports:
         - "127.0.0.1:3000:3000"
   ```

3. Then [apply the change](../../getting-started/configuration.md#apply-a-change). The same section says how to keep this port after an update: `deploy-update.sh` puts back `3000:3000`, which makes port 3000 public again.

4. Install nginx and Certbot:

   ```bash
   sudo apt install nginx certbot python3-certbot-nginx
   ```

5. Create `/etc/nginx/conf.d/allo-scrapper.conf`:

   ```nginx
   server {
       listen 80;
       listen [::]:80;
       server_name theater.example.com;

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
   }
   ```

   The live scrape progress needs no other setting: the server tells nginx not to buffer it.

6. Load it, then get the certificate. Certbot finds this file by its `server_name` and adds HTTPS to it:

   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d theater.example.com
   ```

For other setups, see [Reverse Proxies and Client IPs](./networking.md#reverse-proxies-and-client-ips).

**Option 2: Cloudflare** (easiest)

1. Add your domain to Cloudflare
2. Enable "Full (strict)" SSL/TLS mode
3. Point DNS to your server IP
4. Cloudflare handles HTTPS automatically
5. Count Cloudflare as a proxy in `TRUST_PROXY`: `2` with nginx behind it (see [Reverse Proxies and Client IPs](./networking.md#reverse-proxies-and-client-ips))

### Firewall Configuration

**UFW (Ubuntu):**
```bash
# Allow SSH (IMPORTANT: before enabling the firewall)
sudo ufw allow 22/tcp

# Allow HTTP/HTTPS (if using reverse proxy)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp

# DO NOT expose PostgreSQL port externally
# sudo ufw deny 5432/tcp  # Not needed, denied by default

# Enable the firewall, then check it
sudo ufw enable
sudo ufw status
```

### Security Updates

```bash
# Update system packages
sudo apt update && sudo apt upgrade -y

# Update Docker images
# For the release with migration 028, see "Update that brings migration 028" above
docker pull ghcr.io/phbassin/allo-scrapper:stable
docker compose down && docker compose up -d

# Enable automatic security updates (Ubuntu)
sudo apt install unattended-upgrades
sudo dpkg-reconfigure unattended-upgrades
```

---

## Troubleshooting

### Container Won't Start

**Check logs:**
```bash
docker compose logs ics-web
```

**Common issues:**
- Missing environment variables
- Port already in use
- Database connection failure

**Solution:**
```bash
# Verify .env exists
cat .env

# Check port availability
sudo lsof -i :3000
sudo lsof -i :5432

# Restart everything
docker compose down
docker compose up -d
```

### Database Connection Errors

**Error**: `ECONNREFUSED` or `connection refused`

**Check:**
```bash
# Is database running?
docker compose ps ics-db

# Database logs
docker compose logs ics-db

# Test connection
docker compose exec ics-db pg_isready -U postgres
```

**Solution:**
```bash
# Restart database
docker compose restart ics-db

# If persists, check POSTGRES_HOST in .env
# Should be "ics-db" not "localhost"
```

### Authentication Not Working

**Error**: "jwt malformed" or "jwt must be provided"

**Solution:**
1. Verify `JWT_SECRET` is set in `.env`
2. [Apply the change](../../getting-started/configuration.md#apply-a-change)
3. Clear browser cookies/local storage
4. Re-login to get new token

### Scraper Not Running

**Check cron schedule:**
```bash
# Expect "N cron task(s) scheduled" with N > 0
docker compose logs ics-scraper-cron | grep -E "cron task|schedule"
```

The schedules themselves are in **Admin → Schedules** (enabled, cron expression, last run).

**Manual trigger:** **Admin → Theaters → Scraper tous les cinémas**.

**Verify cron configuration:**
```bash
# Planned tasks seen by the cron scraper
docker compose logs ics-scraper-cron | grep "cron task"

# Verify timezone
grep TZ .env

# Test at crontab.guru
```

### Out of Disk Space

**Check usage:**
```bash
df -h
docker system df
```

**Clean up:**
```bash
# Remove old images
docker image prune -a

# Remove unused volumes (careful!)
docker volume prune

# Remove stopped containers
docker container prune

# Full cleanup
docker system prune -a --volumes
```

### Performance Issues

**Slow response times:**
1. Check container resources: `docker stats`
2. Increase memory limit in `docker-compose.yaml`
3. Add database indexes (see [Database Schema](../../reference/database/schema.md))

**High CPU usage:**
1. Reduce scraper concurrency (`SCRAPE_THEATER_DELAY_MS`)
2. Optimize scrape schedule (less frequent)
3. Add more resources to server

### For More Help

- **Docker Issues**: [Docker Troubleshooting](../../troubleshooting/common-issues.md#docker-issues)
- **Database Issues**: [Database Troubleshooting](../../troubleshooting/database.md)
- **Networking Issues**: [Networking Guide](./networking.md)
- **GitHub Issues**: [Report a bug](https://github.com/PhBassin/allo-scrapper/issues)

---

## Quick Reference

### Essential Commands

```bash
# Start services
docker compose up -d

# Stop services
docker compose down

# Restart service
docker compose restart ics-web

# View logs
docker compose logs -f ics-web

# Database shell
docker compose exec ics-db psql -U postgres -d ics

# Backup database
./scripts/backup-production.sh --host localhost --user postgres

# Update application (compose file, then images)
# For the release with migration 028, see "Update that brings migration 028" above
./scripts/deploy-update.sh <vX.Y.Z> && docker compose pull && docker compose up -d
```

### Important Files

- **`.env`** - Environment configuration
- **`docker-compose.yaml`** - Service orchestration
- **`server/src/config/theaters.json`** - Theater configuration
- **`backups/`** - Database backups

---

## Related Documentation

- **[Docker Setup Guide](./docker.md)** - Docker configuration and optimization
- **[Backup & Restore](./backup-restore.md)** - Database backup workflows
- **[Networking Guide](./networking.md)** - LAN access and CORS setup
- **[Monitoring Guide](./monitoring.md)** - Observability stack setup
- **[Configuration Reference](../../getting-started/configuration.md)** - All environment variables
- **[Troubleshooting](../../troubleshooting/)** - Common issues and solutions

---

[← Back to Documentation](../../README.md)
