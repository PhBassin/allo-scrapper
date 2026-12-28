# Development Setup

Complete guide for setting up a local development environment for Allo-Scrapper.

**Last updated:** March 6, 2026

**Related Documentation:**
- [Installation Guide](../../getting-started/installation.md) - Docker and production setup
- [Quick Start](../../getting-started/quick-start.md) - Get running in 5 minutes
- [Testing Guide](./testing.md) - Running and writing tests
- [Contributing Guide](../../../CONTRIBUTING.md) - Contribution workflow

---

## Table of Contents

- [Prerequisites](#prerequisites)
- [Clone Repository](#clone-repository)
- [Install Dependencies](#install-dependencies)
- [Environment Configuration](#environment-configuration)
- [Database Setup](#database-setup)
- [Running the Application](#running-the-application)
- [Git Hooks](#git-hooks)
- [IDE Setup](#ide-setup)
- [Troubleshooting](#troubleshooting)

---

## Prerequisites

### Required Software

| Software | Minimum Version | Installation |
|----------|----------------|--------------|
| **Node.js** | 24.x | [Download](https://nodejs.org/) |
| **npm** | 10.x | Included with Node.js |
| **Git** | 2.x | [Download](https://git-scm.com/) |
| **Docker** | 24.x | [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker Engine |
| **Docker Compose** | v2.x | Included with Docker Desktop |

### Optional Software

| Software | Purpose | Installation |
|----------|---------|--------------|
| **PostgreSQL** | Local database (alternative to Docker) | [Download](https://www.postgresql.org/download/) |
| **Redis** | Microservice scraper mode | [Download](https://redis.io/download) |
| **VS Code** | Recommended IDE | [Download](https://code.visualstudio.com/) |

### System Requirements

- **OS**: Linux, macOS, or Windows (with WSL2 for Docker)
- **RAM**: 4 GB minimum (8 GB recommended)
- **Disk**: 5 GB free space

---

## Clone Repository

```bash
# Clone the repository
git clone https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper

# Verify you're on the develop branch
git checkout develop
git pull origin develop
```

---

## Install Dependencies

```bash
# Install all workspace dependencies, from the repository root
npm install --legacy-peer-deps
```

This is an npm workspaces monorepo (`client`, `server`, `scraper`, `packages/scraper-protocol`) with a single `package-lock.json`, so one install from the repository root installs everything, including the native `sharp` binaries. `--legacy-peer-deps` is required because of peer-dependency conflicts.

### Common Installation Issues

**Problem**: `sharp` fails to install, or native module errors
```bash
# Solution: reinstall from the repository root
rm -rf node_modules
npm install --legacy-peer-deps
```

---

## Environment Configuration

### 1. Create Environment File

```bash
# Append dev overrides to production template
cat .env.example .env.dev.example > .env
```

This gives you the production base (IMAGE_TAG, POSTGRES_PASSWORD, ALLOWED_ORIGINS, JWT_SECRET) plus dev overrides (POSTGRES_HOST=localhost, NODE_ENV=development, etc.).

### 2. Set Required Secrets

Edit `.env` and set the required secrets:

```
POSTGRES_PASSWORD=yourpassword
JWT_SECRET=<output of: openssl rand -hex 64>
```

Paste the value itself, on one line. `.env` is not a shell script: `JWT_SECRET=$(openssl ...)` is not run, and the server refuses to start with that text as the secret (`JWT_SECRET is too short`).

All other variables (POSTGRES_HOST, PORT, NODE_ENV, TZ, SCRAPE_DAYS, etc.) are already set by `.env.dev.example`. See [.env.dev.example](../../../.env.dev.example) for the full list.

`npm run dev` (Docker) reads this file. If you start the server yourself, also do step 3.

### 3. Manual Start Only: Copy It for the Server and the Scraper

Started by hand, the server and the scraper read the `.env` of **their own folder**, not the one at the root. First set the address of the client in `.env`, or the login is refused:

```
ALLOWED_ORIGINS=http://localhost:5173
```

Then copy the file. Always change the one at the root, then copy it again: a copy overwrites what you wrote in `server/.env` or `scraper/.env`.

```bash
cp .env server/.env
cp .env scraper/.env
```

---

## Database Setup

`npm run dev` starts its own database and Redis: skip this section if you use it.

You can run PostgreSQL via **Docker** (recommended) or install it **locally**.

### Option A: Docker Database (Recommended)

```bash
# Start PostgreSQL and Redis
docker compose -f docker-compose.dev.yml up -d db redis

# Verify they are running
docker compose -f docker-compose.dev.yml ps

# View database logs
docker compose -f docker-compose.dev.yml logs db
```

PostgreSQL is available at `localhost:5432` with credentials from `.env`, and Redis at `localhost:6379`. Do not use `docker compose up ics-db`: that is the production file, and it does not publish the database port.

**Auto-migrations enabled**: The server will automatically create tables and seed the admin user on first startup.

### Option B: Local PostgreSQL

Redis is required too. See [Start PostgreSQL and Redis](../../getting-started/installation.md#5-start-postgresql-and-redis) for the commands without Docker. `.env.dev.example` already points to `localhost`.

---

## Running the Application

### Development Mode (Recommended)

**Option 1: Full Stack with Docker (Easiest)**

```bash
# Start the database, Redis, the server and the client
npm run dev

# View logs
npm run dev:logs

# Stop services
npm run dev:down
```

This starts:
- PostgreSQL on port 5432
- Redis on port 6379 (reachable from your machine only)
- Express API on port 3000
- React dev server (Vite) on port 5173, which forwards `/api` to the API

It does **not** start the scraper: scrape jobs stay queued until you [run it](#running-the-scraper). The ports come from `SERVER_PORT`, `CLIENT_PORT`, `POSTGRES_PORT` and `REDIS_PORT` in `.env`.

If you already had this stack running on Node 20, see [Update a Stack Started Before Node 24](../../getting-started/quick-start.md#update-a-stack-started-before-node-24).

**Access the app**: http://localhost:5173

---

**Option 2: Manual Start (More Control)**

Start each component separately for maximum control. First copy `.env` for the server ([step 3 above](#3-manual-start-only-copy-it-for-the-server-and-the-scraper)). Then, from the repository root:

```bash
# Terminal 1: Start the database and Redis
docker compose -f docker-compose.dev.yml up db redis
```

```bash
# Terminal 2: Start API server (with hot reload)
cd server && npm run dev
```

```bash
# Terminal 3: Start client (with Vite HMR)
cd client && npm run dev
```

**Access the app**: http://localhost:5173

---

### Running the Scraper

The API never scrapes: it queues jobs in Redis, and the scraper microservice runs them.

**Queue a scrape**: log in, open **Admin → Theaters** and click **Scraper tous les cinémas**.

**Run the scraper microservice** (not part of `npm run dev`, which provides its database and Redis). It needs Node.js 24, and Chrome or Chromium to load the theater pages:
```bash
npm install --legacy-peer-deps    # from the repository root, if not done yet
cp .env scraper/.env    # after setting the variables below: the scraper reads its own .env
cp .env server/.env     # only if you start the server by hand; then restart it
cd scraper && RUN_MODE=consumer npm run dev
```

Without `RUN_MODE=consumer`, it takes one job from the queue and stops. In `.env`, before the copy, also set:
- `CHROME_PATH=<path to Chrome or Chromium>`, unless it is `/usr/bin/chromium-headless-shell` (Debian package `chromium-headless-shell`)
- `REDIS_URL=redis://localhost:<REDIS_PORT>`, if you changed `REDIS_PORT`. A server started by hand needs it too

If the API server restarts during a scrape (a change in `server/src`), reload the page: the progress display does not reconnect by itself.

---

### Running Tests

```bash
# Server tests (Vitest)
cd server && npm test              # Watch mode
cd server && npm run test:run      # Single run
cd server && npm run test:coverage # With coverage

# Client tests
cd client && npm test

# Scraper microservice tests
cd scraper && npm test

# E2E tests (Playwright), see CONTRIBUTING.md → E2E tests
export E2E_PORT=3300               # Port 3000 is taken when the app runs
npm run e2e:stack:up               # Build, start and seed their own Docker stack
npm run e2e                        # Headless
npm run e2e:headed                 # With browser
npm run e2e:ui                     # Interactive UI
npm run e2e:stack:down             # Remove the stack, its data and its images
```

---

## Git Hooks

### Install Pre-Push Hook

The pre-push hook runs TypeScript type checking and tests before every push.

```bash
# Install hooks
./scripts/install-hooks.sh

# Verify hook is installed
ls -la .git/hooks/pre-push
```

### What the Hook Does

Before every `git push`, it automatically runs:
1. `tsc --noEmit` - TypeScript type checking
2. `npm run test:run` - All unit tests

**If either fails, the push is blocked** until you fix the issues.

### Bypass Hook (Emergency Only)

```bash
# Skip hook (NOT recommended)
git push --no-verify
```

---

## IDE Setup

### Visual Studio Code (Recommended)

**Recommended Extensions:**

```json
{
  "recommendations": [
    "dbaeumer.vscode-eslint",           // ESLint
    "esbenp.prettier-vscode",           // Prettier
    "ms-vscode.vscode-typescript-next", // TypeScript
    "bradlc.vscode-tailwindcss",        // Tailwind CSS
    "humao.rest-client",                // HTTP requests
    "mtxr.sqltools",                    // SQL tools
    "mtxr.sqltools-driver-pg"           // PostgreSQL driver
  ]
}
```

**Workspace Settings** (`.vscode/settings.json`):

```json
{
  "editor.formatOnSave": true,
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "editor.codeActionsOnSave": {
    "source.fixAll.eslint": true
  },
  "typescript.tsdk": "node_modules/typescript/lib",
  "typescript.enablePromptUseWorkspaceTsdk": true
}
```

---

## Troubleshooting

### Database Connection Errors

**Symptom**: `Error: connect ECONNREFUSED 127.0.0.1:5432`

**Solutions**:
```bash
# Verify database is running
docker compose -f docker-compose.dev.yml ps

# Check database logs
docker compose -f docker-compose.dev.yml logs db

# Restart database
docker compose -f docker-compose.dev.yml restart db

# Verify the settings the server reads when started by hand
grep POSTGRES_ server/.env
```

---

### Port Already in Use

**Symptom**: `Error: listen EADDRINUSE: address already in use :::3000`

**Solutions**:
```bash
# Find process using the port
lsof -i :3000        # macOS/Linux
netstat -ano | findstr :3000  # Windows

# Kill the process
kill -9 <PID>        # macOS/Linux
taskkill /PID <PID> /F  # Windows
```

Or use a different port in `.env`: `SERVER_PORT=3001` with the Docker stack, `PORT=3001` for a server started by hand (then `cp .env server/.env`).

Started by hand on another port, tell the client: `API_PROXY_TARGET=http://localhost:3001 npm run dev`.

---

### Tests Failing After Fresh Install

**Symptom**: `Error: Cannot find package 'sharp'`

**Solution**:
```bash
# Reinstall dependencies from the repository root
rm -rf node_modules
npm install --legacy-peer-deps
```

---

### Hot Reload Not Working

**Vite not updating**:
```bash
# Clear Vite cache
cd client
rm -rf node_modules/.vite
npm run dev
```

**Server not restarting** (`tsx watch`):
```bash
# With the Docker stack
docker compose -f docker-compose.dev.yml restart server

# Without Docker
cd server && npm run dev
```

---

## Default Credentials

After first startup, the system creates a default admin user:

- **Username**: `admin`
- **Password**: random, logged once by the server at its first startup: see [Log In as Admin](../../getting-started/installation.md#1-log-in-as-admin)

Access the admin panel at: http://localhost:5173/admin

---

## Next Steps

Now that your development environment is ready:

1. **Read the contributing guide**: [Contributing](../../../CONTRIBUTING.md)
2. **Understand the workflow**: [CI/CD](./cicd.md)
3. **Learn about testing**: [Testing Guide](./testing.md)
4. **Explore the architecture**: [Architecture Docs](../../reference/architecture/)

---

## Quick Reference

```bash
# Start development environment
npm run dev

# Run tests
cd server && npm test

# Install git hooks
./scripts/install-hooks.sh

# Create a feature branch
git checkout develop
git checkout -b feature/<issue-number>-description

# Default login: admin, password in the server's first startup logs
```

---

[← Back to Documentation](../../README.md)
