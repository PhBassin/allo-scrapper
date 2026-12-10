# Quick Start

Get Allo-Scrapper up and running in 5 minutes using Docker Compose.

## Prerequisites

- **Docker Desktop** or Docker Engine + Docker Compose
- **Git** (to clone the repository)

That's it! No need to install Node.js, PostgreSQL, or any other dependencies.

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

# Generate a JWT secret and set POSTGRES_PASSWORD in .env
# openssl rand -base64 64  →  paste into JWT_SECRET=
```

### 3. Start All Services

```bash
npm run dev
```

This command starts:
- **PostgreSQL database** (port 5432)
- **Express API server** (port 3000) with hot-reload
- **React client dev server** (port 5173) with Vite HMR

**First startup takes ~1 minute** to pull images and initialize the database.

### 4. Access the Application

Open your browser to:

**http://localhost:5173**

You should see the Allo-Scrapper interface.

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
docker compose ps
```

You should see:
- `ics-db` - PostgreSQL (healthy)
- `ics-web` - API server (healthy)
- `ics-client` - React dev server (healthy)

---

## 🎬 Trigger Your First Scrape

### Option 1: Using the Web Interface

1. Navigate to **http://localhost:5173**
2. Click the **"Start Scrape"** button
3. Watch real-time progress as theaters are scraped
4. View showtimes when complete

### Option 2: Using the API

```bash
curl -X POST http://localhost:3000/api/scraper/start
```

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
# All services
npm run dev:logs

# Follow logs in real-time
docker compose logs -f

# Specific service only
docker compose logs -f ics-web
```

### Stop Services

```bash
npm run dev:down
```

### Restart Services

```bash
# Stop and start
npm run dev:down && npm run dev

# Or just restart web service
docker compose restart ics-web
```

### Clean Restart (Reset Database)

```bash
npm run dev:down
docker compose down -v  # Remove volumes (deletes database data)
npm run dev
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
docker compose restart ics-web
```

### Change Scrape Schedule

Scrape schedules are managed in the admin, not in `.env`: open **Admin → Schedules**, then create, edit, enable or disable a schedule (a standard cron expression, e.g. `0 3 * * *` for every day at 3 AM, `0 */6 * * *` for every 6 hours). The default schedule runs every Wednesday at 3 AM.

The cron scraper (`ics-scraper-cron`) picks a change up at once; no restart is needed.

---

## 🐛 Troubleshooting

### Port Already in Use

If ports 3000, 5173, or 5432 are already in use, edit `.env`:

```bash
PORT=8080                    # API server
VITE_PORT=3001              # Client dev server
POSTGRES_PORT=5433          # PostgreSQL
```

### Database Connection Errors

```bash
# Check database is running
docker compose ps ics-db

# View database logs
docker compose logs ics-db

# Restart database
docker compose restart ics-db
```

### Services Not Starting

```bash
# View all logs
docker compose logs

# Check for port conflicts
docker compose down
lsof -i :3000
lsof -i :5173
lsof -i :5432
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
