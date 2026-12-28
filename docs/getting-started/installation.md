# Installation

Detailed installation instructions for different environments and use cases.

## Table of Contents

- [System Requirements](#system-requirements)
- [Installation Methods](#installation-methods)
  - [Docker Compose (Recommended)](#method-1-docker-compose-recommended)
  - [Manual Setup (Local Development)](#method-2-manual-setup-local-development)
  - [Production Installation](#method-3-production-installation)
- [Post-Installation](#post-installation)
- [Verification](#verification)
- [Upgrading](#upgrading)

---

## System Requirements

### Minimum Requirements

- **CPU**: 2 cores
- **RAM**: 4 GB
- **Disk**: 10 GB free space
- **OS**: Linux, macOS, or Windows (with WSL2 for Docker)

### Recommended for Production

- **CPU**: 4 cores
- **RAM**: 8 GB
- **Disk**: 20 GB free space (for database growth and backups)
- **OS**: Ubuntu 22.04 LTS or Debian 12

### Software Dependencies

Choose based on your installation method:

**Docker Compose Method:**
- Docker Engine 24.0+ or Docker Desktop
- Docker Compose v2.0+
- Git

**Manual Setup Method:**
- Node.js 24.x
- npm 10.x or higher
- Git
- PostgreSQL 15.x or higher and Redis 7.x or higher, or Docker to run them
- Chrome or Chromium, for the scraper

---

## Installation Methods

### Method 1: Docker Compose (Recommended)

**Best for:** Quick start, development, small deployments, testing

#### 1. Install Docker

**Ubuntu/Debian:**
```bash
# Install Docker
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh

# Add your user to docker group (optional, avoids sudo)
sudo usermod -aG docker $USER
newgrp docker
```

**macOS:**
```bash
# Install Docker Desktop
brew install --cask docker
# Open Docker Desktop from Applications
```

**Windows:**
- Download and install [Docker Desktop for Windows](https://www.docker.com/products/docker-desktop/)
- Enable WSL2 backend

#### 2. Clone the Repository

```bash
git clone https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper
```

#### 3. Configure Environment

Create `.env` for the mode you want. Run **only one** of these two commands: each one overwrites `.env`.

Development mode:
```bash
cat .env.example .env.dev.example > .env
```

Production mode (4 variables), from the `main` branch, whose compose file matches the `stable` images:
```bash
git checkout main
cp .env.example .env
```

Generate the two secrets, then paste them after `POSTGRES_PASSWORD=` and `JWT_SECRET=` in `.env`:
```bash
openssl rand -hex 32   # → POSTGRES_PASSWORD
openssl rand -hex 64   # → JWT_SECRET
nano .env
```

#### 4. Start Services

```bash
# Development mode (hot-reload enabled): db, redis, server, client; no scraper
npm run dev

# Production mode (optimized builds)
docker compose up -d
```

#### 5. Initialize Database

Nothing to run: the server creates the tables and the admin user at its first start.

**Done!** Access the app at http://localhost:5173 (dev) or http://localhost:3000 (production), and [log in as admin](#1-log-in-as-admin).

---

### Method 2: Manual Setup (Local Development)

**Best for:** Contributing to the project, customizing the codebase, learning the architecture

#### 1. Install Node.js

**Ubuntu/Debian:**
```bash
# Install Node.js 24.x via NodeSource
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
```

**macOS:**
```bash
brew install node@24
# Then run the PATH command that brew prints
```

**Windows:**
- Download and install from [nodejs.org](https://nodejs.org/)

Verify installation:
```bash
node --version  # Should be 24.x
npm --version   # Should be 10.x or higher
```

#### 2. Clone Repository

```bash
git clone https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper
```

#### 3. Install Dependencies

```bash
# All workspace dependencies, from the repository root
npm install --legacy-peer-deps
```

This is an npm workspaces monorepo (`client`, `server`, `scraper`, `packages/scraper-protocol`) with a single `package-lock.json`, so one install from the repository root installs everything, including the native `sharp` binaries. `--legacy-peer-deps` is required because of peer-dependency conflicts.

#### 4. Configure Environment

```bash
# Production template + dev overrides
cat .env.example .env.dev.example > .env

# Generate the JWT secret
openssl rand -hex 64

nano .env
```

Set these values in `.env` (the last one is a line to add):
```
POSTGRES_PASSWORD=yourpassword
JWT_SECRET=<the value printed above>
ALLOWED_ORIGINS=http://localhost:5173
CHROME_PATH=<path to Chrome or Chromium, for the scraper>
```

`ALLOWED_ORIGINS` is the address of the client: with the default value, the login is refused. The dev overrides already set `POSTGRES_HOST=localhost` and the other local values.

The server and the scraper each read the `.env` of **their own folder**, not the one at the root. Always change the one at the root, then copy it again:

```bash
cp .env server/.env
cp .env scraper/.env
```

#### 5. Start PostgreSQL and Redis

**With Docker (any system):**
```bash
docker compose -f docker-compose.dev.yml up -d db redis
```

This creates the `ics` database, with the password from `.env`.

**Without Docker (Ubuntu 24.04+ / Debian 12+):**
```bash
# Install and start both
sudo apt install postgresql redis-server
sudo systemctl enable --now postgresql redis-server

# Create the database, and give the postgres user the password you put in .env
sudo -u postgres createdb ics
sudo -u postgres psql -c "ALTER USER postgres PASSWORD 'yourpassword'"
```

#### 6. Start Services

Run each one in its own terminal, from the repository root.

**Terminal 1 - API Server:**
```bash
cd server
npm run dev
# Runs on http://localhost:3000
```

Its first start creates the tables and prints the admin password: note the line that starts with `Password:`.

**Terminal 2 - React Client:**
```bash
cd client
npm run dev
# Runs on http://localhost:5173
```

**Terminal 3 - Scraper:** see [Running the Scraper](../guides/development/setup.md#running-the-scraper). Without it, scrape jobs stay queued.

Open http://localhost:5173 and [log in as admin](#1-log-in-as-admin).

#### 7. Install Git Hooks (Optional but Recommended)

```bash
./scripts/install-hooks.sh
```

This installs pre-push hooks that run TypeScript checks and tests before pushing.

---

### Method 3: Production Installation

**Best for:** Production deployments, VPS/cloud hosting, high-traffic sites

For complete production deployment instructions, see:
- **[Production Deployment Guide](../guides/deployment/production.md)** - Complete production setup
- **[Docker Setup Guide](../guides/deployment/docker.md)** - Docker optimization for production

**Quick Production Start:**

```bash
# Clone the `main` branch: its compose file matches the `stable` images
git clone --branch main https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper

# Configure environment for production (4 variables only)
cp .env.example .env
openssl rand -hex 32   # → POSTGRES_PASSWORD
openssl rand -hex 64   # → JWT_SECRET
nano .env              # Paste the two values

# Pull pre-built images from GitHub Container Registry
docker compose pull

# Start production stack
docker compose up -d

# Verify health
curl http://localhost:3000/api/health
```

**Important Production Settings:**

In `.env`, the only required settings are:
```
POSTGRES_PASSWORD=<strong password>
JWT_SECRET=<output of: openssl rand -hex 64>
ALLOWED_ORIGINS=https://your-domain.com
```
Most other variables (PORT, TZ, etc.) are hardcoded in `docker-compose.yaml`.

See [Configuration Guide](./configuration.md) for all environment variables.

---

## Post-Installation

### 1. Log In as Admin

On an empty database, the first start creates the user `admin` with a **random password**, and logs it **once**. Look for it right after the first start:

| How you run the app | Where the password is |
|---------------------|-----------------------|
| `docker compose up -d` (production) | `docker compose logs ics-web \| grep "Password:"` |
| `npm run dev` (Docker, development) | `docker compose -f docker-compose.dev.yml logs server \| grep "Password:"` |
| Server started by hand | In the server's terminal, on the line that starts with `Password:` (or in the output of `npm run db:migrate`, if you ran it first) |

Log in with it, then change it: click your username → **Change Password**.

**Save it now.** Docker deletes these logs with the container: `docker compose down`, an update or a change in `.env` is enough.

If you start the app with other `-f` or `--env-file` options, keep them in all these commands (see [Apply a Change](./configuration.md#apply-a-change)).

**Lost password.** Another user who can manage users can set a new one in **Admin → Users**. If there is none, the only documented way is to start again from an empty database, which **deletes all its data**. The first start then logs a new password:

| How you run the app | Commands |
|---------------------|----------|
| `docker compose up -d` (production) | [Reset Database](../guides/deployment/production.md#reset-database) |
| `npm run dev` (Docker, development) | `docker compose -f docker-compose.dev.yml down -v`, then `npm run dev` |
| Server started by hand, database in Docker | Stop the server, then `docker compose -f docker-compose.dev.yml down -v` and `docker compose -f docker-compose.dev.yml up -d db redis`. Start the server again |
| Server started by hand, database without Docker | Stop the server, then `sudo -u postgres dropdb ics` and `sudo -u postgres createdb ics`. Start the server again |

### 2. Configure Theaters

The first start loads a list of theaters. To add one, open **Admin → Theaters**, click **Add Theater** and paste the address of its page on the source site.

See [Scraper Reference](../reference/scraper.md) for theater configuration details.

### 3. Run First Scrape

1. Log in as `admin`
2. Open **Admin → Theaters**
3. Click **Scraper tous les cinémas**

The scraper must be running. `docker compose up -d` starts it; in development, [start it yourself](../guides/development/setup.md#running-the-scraper).

### 4. Set Up Backups (Production)

```bash
# Test backup
./scripts/backup-production.sh \
  --host localhost \
  --user postgres \
  --database ics

# Set up automated daily backups
crontab -e

# Add this line (daily backup at 2 AM):
0 2 * * * /path/to/allo-scrapper/scripts/backup-production.sh --host localhost --user postgres
```

See [Backup & Restore Guide](../guides/deployment/backup-restore.md) for complete backup setup.

---

## Verification

### Check All Services

```bash
# Docker Compose installation
docker compose ps

# Manual installation
curl http://localhost:3000/api/health
curl http://localhost:5173
```

### Run Tests

```bash
# Server tests
cd server
npm test

# E2E tests, on their own Docker stack (see CONTRIBUTING.md),
# on another port than the installed app
cd ..
export E2E_PORT=3100
npm run e2e:stack:up
npm run e2e
npm run e2e:stack:down
```

### Check Logs

```bash
# Docker Compose
docker compose logs

# Manual installation
# Check terminal where services are running
```

---

## Upgrading

### Docker Compose Method

If you changed `docker-compose.yaml`, `git pull` refuses to run: see [Apply a Change](./configuration.md#apply-a-change).

```bash
# Pull latest code
git pull origin main

# Pull latest images
docker compose pull

# Restart services (runs migrations automatically)
docker compose down
docker compose up -d
```

If the update brings migration 028, start `ics-web` before the scrapers: see
[Update that brings migration 028](../guides/deployment/production.md#update-that-brings-migration-028).

### Manual Setup Method

```bash
# Pull latest code
git pull origin main

# Update dependencies (from the repository root)
npm install --legacy-peer-deps

# Run database migrations
cd server && npm run db:migrate && cd ..

# Rebuild and restart
# Stop running services (Ctrl+C in terminals)
cd server && npm run build && cd ..
cd client && npm run build && cd ..

# Restart services
```

### Check Changelog

Always review [CHANGELOG.md](../project/changelog.md) before upgrading for:
- Breaking changes
- Migration notes
- New features
- Configuration changes

---

## Uninstalling

### Docker Compose

```bash
# Stop services, remove the volumes (deletes database data) and the images
docker compose down -v --rmi all

# Remove repository
cd ..
rm -rf allo-scrapper
```

### Manual Setup

```bash
# Stop services (Ctrl+C in terminals)

# PostgreSQL and Redis in Docker: remove them (deletes database data)
docker compose -f docker-compose.dev.yml down -v

# Without Docker: drop the database
sudo -u postgres dropdb ics

# Remove repository
cd ..
rm -rf allo-scrapper

# Without Docker, optionally: sudo apt remove postgresql redis-server
```

---

## Troubleshooting Installation

### Port Conflicts

**With `npm run dev`** (Docker), change the ports in `.env`: `SERVER_PORT`, `CLIENT_PORT`, `POSTGRES_PORT` and `REDIS_PORT`.

**With the manual setup** (Method 2), change `.env` at the root, then copy it to `server/` and `scraper/` again:
- API server: `PORT=3001`, and start the client with `API_PROXY_TARGET=http://localhost:3001 npm run dev`
- PostgreSQL: `POSTGRES_PORT=5433`
- Redis: `REDIS_PORT=6380` for the container, and `REDIS_URL=redis://localhost:6380` for the server and the scraper

**In production mode**, only port 3000 is published. Change it in `docker-compose.yaml`, under `ics-web`: `"8080:3000"` serves the app on port 8080. Set `ALLOWED_ORIGINS` in `.env` to the new address, then [apply the change](./configuration.md#apply-a-change); the same section says how to keep this port after an update.

### Database Connection Errors

```bash
# Check PostgreSQL is running
sudo systemctl status postgresql  # Linux
brew services list                # macOS

# Check connection
psql -h localhost -U postgres -d ics
```

### Permission Errors (Docker)

```bash
# Add user to docker group
sudo usermod -aG docker $USER
newgrp docker

# Fix volume permissions
sudo chown -R $USER:$USER .
```

### Build Failures

```bash
# Clear npm cache
npm cache clean --force

# Remove node_modules and reinstall
rm -rf node_modules server/node_modules client/node_modules
npm run install:all
```

For more troubleshooting, see [Troubleshooting Guide](../troubleshooting/).

---

## Next Steps

After installation:

- **[Configuration Guide](./configuration.md)** - Complete environment variable reference
- **[Quick Start Guide](./quick-start.md)** - Get familiar with basic usage
- **[Development Setup](../guides/development/setup.md)** - Set up for contributing
- **[Production Deployment](../guides/deployment/production.md)** - Production best practices
- **[API Reference](../reference/api/)** - Explore the API

---

[← Back to Getting Started](./README.md) | [Next: Configuration →](./configuration.md)
