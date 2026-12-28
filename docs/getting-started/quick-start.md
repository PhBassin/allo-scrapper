# Quick Start

Get Allo-Scrapper up and running in 5 minutes using Docker Compose.

## Prerequisites

- **Docker Desktop** or Docker Engine + Docker Compose
- **Git** (to clone the repository)

No need to install PostgreSQL or Redis. `npm run dev` is only a shortcut: without Node.js on your machine, run `docker compose -f docker-compose.dev.yml up --build` instead.

---

## 🚀 Quick Setup

### 1. Clone the Repository

```bash
git clone https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper
```

### 2. Configure Environment

```bash
# Create .env with production base + dev overrides
cat .env.example .env.dev.example > .env

# Generate a JWT secret (one line), to paste after JWT_SECRET= in .env
openssl rand -base64 48
```

Then edit `.env` and set `JWT_SECRET` and `POSTGRES_PASSWORD`. Paste the value itself: `.env` is not a shell script, so `$(openssl ...)` would not be run. Without `JWT_SECRET`, `npm run dev` stops at once and names the missing variable.

### 3. Start All Services

```bash
npm run dev
```

This command starts:
- **PostgreSQL database** (port 5432)
- **Express API server** (port 3000) with hot-reload
- **Redis** (port 6379, reachable from your machine only)
- **React client dev server** (port 5173) with Vite HMR, which forwards `/api` to the API server

It does **not** start the scraper: scrape jobs stay queued until you [run it yourself](#-trigger-your-first-scrape).

**First startup takes 1 to 2 minutes** to pull images, install the dependencies and initialize the database. Wait for `Server running on port 3000` in the logs.

### 4. Access the Application

Open your browser to:

**http://localhost:5173**

You should see the Allo-Scrapper interface. Log in as `admin`, with the random password the server logged once, at its first startup:

```bash
docker compose -f docker-compose.dev.yml logs server | grep "Password:"
```

Save it: those logs go away with `npm run dev:down`. If you lost it, [reset the database](#clean-restart-reset-database) to get a new one.

---

## ✅ Verify Installation

### Check API Health

```bash
curl http://localhost:3000/api/health
```

Expected response:
```json
{
  "success": true,
  "data": {
    "status": "healthy",
    "timestamp": "2026-03-01T20:00:00.000Z",
    "database": "connected"
  }
}
```

### View Running Services

```bash
docker compose -f docker-compose.dev.yml ps
```

You should see:
- `db` - PostgreSQL (healthy)
- `redis` - Redis (healthy)
- `server` - API server
- `client` - React dev server

---

## 🎬 Trigger Your First Scrape

### Start the Scraper

The API only queues scrape jobs; the scraper runs them. Start it on your machine, in another terminal (requires Node.js 24):

```bash
npm install --legacy-peer-deps
cp .env scraper/.env    # the scraper reads its own .env
cd scraper && RUN_MODE=consumer npm run dev
```

Without `RUN_MODE=consumer`, it takes one job from the queue and stops. If you changed `REDIS_PORT`, also set `REDIS_URL=redis://localhost:<REDIS_PORT>` in `scraper/.env`.

### Queue a Scrape

1. Log in at **http://localhost:5173**
2. Click the **"Start Scrape"** button
3. Watch real-time progress as theaters are scraped
4. View showtimes when complete

**Note:** The first scrape may take several minutes depending on the number of configured theaters.

---

## 📊 View the Results

After scraping completes:

### Web Interface

- **Home page**: View all theaters and their showtime counts
- **Theater details**: Click a theater to see its complete schedule
- **Reports**: View statistics and aggregated data

### API

```bash
# Get all theaters
curl http://localhost:3000/api/theaters

# Get showtimes report
curl http://localhost:3000/api/reports/showtimes

# Get all movies
curl http://localhost:3000/api/movies
```

---

## 🛠️ Common Commands

### View Logs

```bash
# All services, in real time
npm run dev:logs

# Specific service only
docker compose -f docker-compose.dev.yml logs -f server
```

### Stop Services

```bash
npm run dev:down
```

### Restart Services

```bash
# Stop and start
npm run dev:down && npm run dev

# Or just restart the API server
docker compose -f docker-compose.dev.yml restart server
```

### Clean Restart (Reset Database)

```bash
docker compose -f docker-compose.dev.yml down -v  # Remove volumes (deletes database data)
npm run dev
```

### Update a Stack Started Before Node 24

Older versions of `docker-compose.dev.yml` (Node 20, no Redis) rewrote `package-lock.json` and left `node_modules` folders owned by root in the checkout. After pulling the new version:

```bash
git restore package-lock.json   # only if you did not change it yourself
npm run dev
```

The new stack updates the installed packages and gives the folders back to you; your database is kept. Set `JWT_SECRET` in `.env` first if it is empty. If the server or the client still fails on a package, recreate their `node_modules` volumes:

```bash
docker compose -f docker-compose.dev.yml up --build --renew-anon-volumes
```

---

## 🔧 Customization

### Add Your Own Theaters

Edit the theater configuration file:

```bash
# File: server/src/config/theaters.json
nano server/src/config/theaters.json
```

Add a theater entry:
```json
{
  "id": "C0001",
  "name": "My Local Theater",
  "url": "https://www.allocine.fr/seance/salle_gen_csalle=C0001.html"
}
```

Restart the API server:
```bash
docker compose -f docker-compose.dev.yml restart server
```

### Change Scrape Schedule

Scrape schedules are managed in the admin, not in `.env`: open **Admin → Schedules**, then create, edit, enable or disable a schedule (a standard cron expression, e.g. `0 3 * * *` for every day at 3 AM, `0 */6 * * *` for every 6 hours). The default schedule runs every Wednesday at 3 AM.

The cron scraper (`ics-scraper-cron`) picks a change up at once; no restart is needed.

---

## 🐛 Troubleshooting

### Port Already in Use

If ports 3000, 5173, 5432 or 6379 are already in use, edit `.env`:

```bash
SERVER_PORT=8080            # API server
CLIENT_PORT=3001            # Client dev server
POSTGRES_PORT=5433          # PostgreSQL
REDIS_PORT=6380             # Redis
```

### Database Connection Errors

```bash
# Check database is running
docker compose -f docker-compose.dev.yml ps db

# View database logs
docker compose -f docker-compose.dev.yml logs db

# Restart database
docker compose -f docker-compose.dev.yml restart db
```

### Services Not Starting

```bash
# View all logs
npm run dev:logs

# Check for port conflicts
npm run dev:down
lsof -i :3000
lsof -i :5173
lsof -i :5432
lsof -i :6379
```

For more troubleshooting, see [Troubleshooting Guide](../troubleshooting/).

---

## 📚 Next Steps

Now that you're up and running:

- **[Installation Guide](./installation.md)** - Detailed installation options (manual setup, production)
- **[Configuration Guide](./configuration.md)** - Complete environment variable reference
- **[API Reference](../reference/api/)** - Explore the REST API
- **[Development Setup](../guides/development/setup.md)** - Set up for development and contributing
- **[Production Deployment](../guides/deployment/production.md)** - Deploy to production

---

## 💡 Tips

- **Hot Reload**: Code changes in `server/` and `client/` automatically reload
- **Database GUI**: Use [pgAdmin](https://www.pgadmin.org/) or [DBeaver](https://dbeaver.io/) to connect to `localhost:5432`
- **API Testing**: Use [Postman](https://www.postman.com/) or [HTTPie](https://httpie.io/) for API exploration
- **Monitoring**: Enable the monitoring stack with `docker compose --env-file .env --env-file .env.monitoring -f docker-compose.yaml -f docker-compose.monitoring.yml up -d`

---

[← Back to Getting Started](./README.md) | [Next: Installation →](./installation.md)
