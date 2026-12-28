# 🎬 Allo-Scrapper

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express.js](https://img.shields.io/badge/Express.js-4.x-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![React](https://img.shields.io/badge/React-18+-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15+-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)

**Theater showtimes aggregator** that scrapes and centralizes movie screening schedules from the source website theater pages. Built with Express.js, React, and PostgreSQL, fully containerized with Docker.

> **Latest Version**: 4.3.0 | **Status**: Production Ready ✅

---

## 📋 Table of Contents

- [Features](#-features)
- [Architecture](#-architecture)
- [White-Label Branding](#-white-label-branding)
- [Quick Start](#-quick-start)
- [Documentation](#-documentation)
- [Contributing](#-contributing)
- [License](#-license)
- [Support](#-support)

---

## ✨ Features

- **Automated Scraping**: Scheduled scraping of theater showtimes from the source website
- **Scraper Resilience**: Automatic HTTP 429 rate limit detection with graceful shutdown
- **RESTful API**: Complete Express.js backend with TypeScript
- **Modern UI**: React SPA with Vite for fast development
- **Real-time Progress**: Server-Sent Events (SSE) for live scraping updates
- **Weekly Reports**: Track theater programs and identify new releases
- **White-Label Branding**: Complete customization (site name, logo, colors, fonts, footer) via admin panel
- **User Management**: Role-based access control with comprehensive user CRUD
- **Role Management**: Full CRUD for custom roles with granular permission assignment via admin panel
- **JWT Authentication**: Secure user authentication with token-based sessions
- **Password Management**: Change password functionality for authenticated users
- **Content Security Policy**: Strict CSP without unsafe-inline/unsafe-eval in script-src
- **Session Expiry Handling**: Expired JWTs are invalidated client-side and protected routes redirect to login
- **Rate Limiting**: Comprehensive rate limiting per endpoint type (auth, public, protected)
- **Performance Optimized**: JSON parse caching with LRU eviction (95-99% hit rate)
- **Docker Ready**: Full containerization with multi-stage builds (linux/amd64)
- **CI/CD**: GitHub Actions workflow for automated Docker image builds
- **Scraper Microservice**: Standalone scraper service communicates with the API via Redis job queue and pub/sub
- **Observability**: Prometheus metrics, Grafana dashboards, Loki log aggregation, Tempo distributed tracing
- **Production Ready**: Health checks, error handling, and database migrations

---

## 🏗 Architecture

```
┌─────────────────┐
│   React SPA     │  Port 80 (production) / 5173 (dev)
│   (Vite + TS)   │
└────────┬────────┘
         │ HTTP API / SSE
         ▼
┌─────────────────┐    Redis pub/sub    ┌───────────────────┐
│  Express.js API │◄───────────────────►│ Scraper           │
│  (TypeScript)   │   scrape:jobs queue │ Microservice      │
│  API + frontend │────────────────────►│ (ics-scraper)     │
│  only — no      │                    │                   │
│  scraping code  │                    │  ┌─────────────┐  │
│                 │                    │  │ Cron        │  │
│                 │                    │  │ (ics-scraper│  │
│                 │                    │  │  -cron)     │  │
└────────┬────────┘                    └────────┬──────────┘
         │ SQL                                  │ SQL
         └──────────────────┬───────────────────┘
                            ▼
              ┌─────────────────────────┐
              │   PostgreSQL  Port 5432 │
              │  theaters / movies /      │
              │  showtimes / reports    │
              └─────────────────────────┘

              ┌─────────────────────────┐
              │   Redis  (mandatory)    │  Job queue + progress pub/sub
              └─────────────────────────┘

  Monitoring (separate compose file — docker-compose.monitoring.yml):
  Prometheus :9090 → Grafana :3001
  Loki + Promtail (logs) → Grafana
  Tempo :3200 (traces, OTLP :4317) → Grafana
  Start with: docker compose --env-file .env --env-file .env.monitoring \
                -f docker-compose.yaml -f docker-compose.monitoring.yml up -d
  (see .env.monitoring.example for required variables)
```

**Data Flow:**
1. Client makes HTTP requests to Express API (`/api/*`)
2. API routes handle business logic and validate requests
3. API publishes scrape jobs to Redis (`scrape:jobs` queue) — the scraper microservice picks them up
4. Scraper fetches data from the source website and writes results directly to PostgreSQL
5. Progress events flow back to the API via Redis pub/sub → SSE → client
6. PostgreSQL stores structured theater, movie, and showtime data
7. Client receives JSON responses and renders UI

---

## 🎨 White-Label Branding

Allo-Scrapper supports complete white-label customization through a comprehensive admin panel. Transform the application to match your brand identity with custom colors, fonts, logo, and more.

### Admin Panel Access

1. Navigate to `/admin/settings` (requires admin role)
2. Log in as `admin`. Its password is random, and the server logs it once, at its first start: see [Log In as Admin](./docs/getting-started/installation.md#1-log-in-as-admin)

⚠️ **Important:** Change this password after the first login (click your username → "Change Password").

### Customization Options

The admin panel provides five tabs for complete branding control:

#### 1. General Settings
- **Site Name**: Displayed in header, page title, and footer
- **Logo**: Custom logo image (PNG/JPG/SVG, max 200KB, min 100x100px)
- **Favicon**: Browser tab icon (ICO/PNG, max 50KB, 32x32 or 64x64px)

#### 2. Color Scheme
Customize 9 color variables with live preview:
- **Primary**: Main brand color (buttons, links, highlights)
- **Secondary**: Header, footer background
- **Accent**: Call-to-action elements
- **Background**: Page background
- **Surface**: Card backgrounds
- **Text Primary**: Main text color
- **Text Secondary**: Muted text (labels, captions)
- **Success**: Success messages and indicators
- **Error**: Error messages and alerts

All colors must be valid hex codes (e.g., `#FECC00`, `#1F2937`, `#FFF`).

#### 3. Typography
- **Heading Font**: Choose from 15+ Google Fonts for headings (h1-h6)
- **Body Font**: Choose font for body text and UI elements
- **Live Preview**: See font changes in real-time

**Available Google Fonts:**
Inter, Roboto, Open Sans, Lato, Montserrat, Poppins, Raleway, Nunito, PT Sans, Source Sans Pro, Work Sans, Archivo, Manrope, DM Sans, Plus Jakarta Sans

#### 4. Footer Customization
- **Footer Text**: Custom message with dynamic placeholders:
  - `{site_name}` → Site name from General settings
  - `{year}` → Current year
- **Footer Links**: Add unlimited custom links (e.g., Privacy Policy, Contact, About)
  - Each link: Label + URL
  - Drag to reorder

#### 5. Email Branding
- **From Name**: Sender name for system emails
- **From Address**: Sender email address
- **Header Color**: Email template header background
- **Footer Text**: Email template footer message

### Configuration Management

**Export Settings** (backup):
```bash
# Using admin panel: Click "Export Configuration" button

# Using API:
# Log in and keep the session cookies (the Origin must be in ALLOWED_ORIGINS)
curl -c cookies.txt -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<your-password>"}'

# Read the CSRF token, required by every write request
CSRF=$(awk '$6 == "csrf_token" {print $7}' cookies.txt)

# Keep only "data": this is the format that the import expects
curl -b cookies.txt -X POST -H "X-CSRF-Token: $CSRF" \
  http://localhost:3000/api/settings/export | jq '.data' > settings-backup.json
```

**Import Settings** (restore from backup):
```bash
# Using admin panel: Click "Import Configuration" button and select JSON file

# Using API (log in and read the CSRF token as above):
curl -b cookies.txt -X POST -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d @settings-backup.json \
  http://localhost:3000/api/settings/import
```

**Reset to Defaults**:
- Click "Reset to Defaults" button in admin panel
- Restores original Allo-Scrapper branding

### User Role Management

The system supports two roles:

| Role | Permissions |
|------|-------------|
| **admin** | Full access: Settings, user management, reports, scraping control |
| **user** | Limited access: View theater schedules only |

**Safety Features:**
- Cannot delete the last admin user
- Cannot demote the last admin to user role
- Admin authentication required to create new users
- Self-deletion prevention

**Managing Users** (admin only):
1. Navigate to `/admin/users`
2. Create, edit, delete users
3. Change user roles
4. Reset user passwords (generates secure random password)

### API Access

Settings and user management are available via REST API:

- **Settings API**: `/api/settings/*` - See the [Settings API reference](./docs/reference/api/settings.md)
- **Users API**: `/api/users/*` - See the [Users API reference](./docs/reference/api/users.md)
- **Theme CSS**: `/api/theme.css` - Dynamically generated CSS with theme variables

For complete API documentation, see the [API reference](./docs/reference/api/README.md).

### Best Practices

1. **Backup before major changes**: Use export feature before making significant branding changes
2. **Test in staging first**: If using multi-environment setup
3. **Use high contrast colors**: Ensure accessibility (WCAG AA minimum)
4. **Optimize images**: Compress logo/favicon before upload to stay under size limits
5. **Change the first admin password**: it was written to the server logs
6. **Create backup admin**: Have at least 2 admin users before deleting/demoting accounts

### Troubleshooting

**Images not uploading:**
- Check file size (Logo: 200KB max, Favicon: 50KB max)
- Verify format (PNG, JPG, SVG for logo; ICO, PNG for favicon)
- Ensure dimensions meet minimums (Logo: 100x100px+, Favicon: 32x32 or 64x64)

**Settings not saving:**
- Check browser console for error messages
- Verify JWT token is valid (try logging out and back in)
- Check network tab for API errors

**Theme not applying:**
- Hard refresh browser (Ctrl+F5 or Cmd+Shift+R)
- Clear browser cache
- Check `/api/theme.css` endpoint directly

For detailed user guide, see [Admin Panel Guide](./docs/guides/administration/admin-panel.md).

---

## 🚀 Quick Start

### Prerequisites

- Docker and Docker Compose installed
- Port 3000 available (for development, also 5173, 5432 and 6379)
- OpenSSL installed (for JWT secret generation)
  - Linux/macOS: Pre-installed
  - Windows: Use Git Bash or WSL

### Option A: Using Pre-built Images (Recommended)

The easiest way to deploy is using pre-built Docker images from GitHub Container Registry.

```bash
# Clone the `main` branch: its compose file matches the `stable` images
git clone --branch main https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper

# Create the environment file
cp .env.example .env

# Generate the two secrets
openssl rand -hex 32   # → POSTGRES_PASSWORD
openssl rand -hex 64   # → JWT_SECRET
```

Edit `.env` and paste the two values after `POSTGRES_PASSWORD=` and `JWT_SECRET=`. Then:

```bash
# Start all services (database auto-migrates on first startup)
docker compose up -d

# Show the admin password (nothing yet? wait a few seconds)
docker compose logs ics-web | grep "Password:"
```

**Save this password now**: it is logged only once, and an update or a change in `.env` deletes the logs.

**First scrape:** open http://localhost:3000, click **Connexion** and log in as `admin` with that password. Then open **Admin → Theaters** and click **Scraper tous les cinémas**.

**Access the application:**
- Web UI: http://localhost:3000
- API: http://localhost:3000/api
- Health check: http://localhost:3000/api/health
  - Returns database connectivity status
  - Cached for 5 seconds to prevent connection pool exhaustion
  - Rate limited to 10 req/min per IP (requests from inside the container are exempt, such as the Docker health check; Kubernetes HTTP probes are not)

**Update to latest version:**
```bash
# Pull the latest image and restart
docker compose pull
docker compose up -d
```

If the update brings migration 028, start `ics-web` before the scrapers: see
[Update that brings migration 028](./docs/guides/deployment/production.md#update-that-brings-migration-028).

### Option B: Building Locally

To run images built from your checkout, build them under the name `docker-compose.yaml` expects, with a tag of your own:

```bash
# Clone the repository
git clone https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper

# Create .env and set POSTGRES_PASSWORD and JWT_SECRET, as in Option A
cp .env.example .env

# Build the two images
docker build -t ghcr.io/phbassin/allo-scrapper:local .
docker build -f Dockerfile.scraper -t ghcr.io/phbassin/allo-scrapper-scraper:local .
```

In `.env`, also set `IMAGE_TAG=local`. Then start the services with `docker compose up -d`, and continue as in Option A (admin password, first scrape).

### Option C: Local Development

The server, the client and the scraper run on your machine; Docker only runs PostgreSQL and Redis. To run everything in Docker instead, see the [Quick Start guide](./docs/getting-started/quick-start.md).

**Prerequisites:**
- Node.js 24
- Docker (or your own PostgreSQL 15+ and Redis: see [Manual Setup](./docs/getting-started/installation.md#method-2-manual-setup-local-development))
- Chrome or Chromium, for the scraper

**Setup:**
```bash
# Clone repository
git clone https://github.com/PhBassin/allo-scrapper.git
cd allo-scrapper

# Install all workspace dependencies, from the repository root
npm install --legacy-peer-deps

# Create the environment file, and generate a JWT secret
cat .env.example .env.dev.example > .env
openssl rand -hex 64
```

Edit `.env` and set:
- `JWT_SECRET`: the value printed above
- `POSTGRES_PASSWORD`: a password of your choice
- `ALLOWED_ORIGINS=http://localhost:5173`: the address of the client; without it, the login is refused
- `CHROME_PATH`: the path to your Chrome or Chromium, for the scraper (add this line)

```bash
# The server and the scraper read the .env of their own folder.
# Always change the .env at the root, then copy it again.
cp .env server/.env
cp .env scraper/.env

# Start PostgreSQL and Redis
docker compose -f docker-compose.dev.yml up -d db redis
```

Then start each program in its own terminal, from the repository root:

```bash
# Terminal 1 - API server, on http://localhost:3000.
# Its first start creates the tables and prints the admin password ("Password: ...")
cd server && npm run dev
```

```bash
# Terminal 2 - Frontend dev server, on http://localhost:5173
cd client && npm run dev
```

```bash
# Terminal 3 - Scraper
cd scraper && RUN_MODE=consumer npm run dev
```

Log in as `admin` at http://localhost:5173, and start the first scrape as in Option A. See [Running the Scraper](./docs/guides/development/setup.md#running-the-scraper) for its settings.

**⚠️ Important:** This is an npm workspaces monorepo (`client`, `server`, `scraper`, `packages/scraper-protocol`) with a single `package-lock.json`, so one install from the repository root installs everything, including the native `sharp` binaries. `--legacy-peer-deps` is required because of peer-dependency conflicts.

**Troubleshooting:**
If you encounter `Cannot find package 'sharp'` errors, reinstall from the repository root:
```bash
rm -rf node_modules
npm install --legacy-peer-deps
```

For production deployment and advanced configuration, see the [production deployment guide](./docs/guides/deployment/production.md) and the [Docker guide](./docs/guides/deployment/docker.md). For Kubernetes, see [`deploy/k8s/`](./deploy/k8s/README.md).

---

## ⚙️ Configuration

### Frontend Build Configuration

The frontend application name can be customized via Docker build arguments:

| Variable | Description | Default | Used By |
|----------|-------------|---------|---------|
| `VITE_APP_NAME` | Application name (browser tab, header, footer) | `Allo-Scrapper` | Docker build, GitHub Actions |

**Local Development:**
```bash
# In .env file (root directory)
VITE_APP_NAME=Allo-Scrapper

# Run Vite dev server (reads from .env at runtime)
cd client
npm run dev
```

**Docker Build:**
```bash
# Using docker-compose.yaml (reads from .env file)
docker compose build

# Manual build with custom name
docker build --build-arg VITE_APP_NAME="My Theater App" .
```

**GitHub Actions:**
The app name is set in `.github/workflows/docker-build-push.yml` as a build argument. All images built by CI/CD (develop, main, PR) use the configured name.

For complete environment variable documentation, see the [configuration guide](./docs/getting-started/configuration.md).

### Dynamic White-Label Theme

The application supports **runtime theme customization** via the admin panel, allowing you to change branding, colors, fonts, and footer without rebuilding the Docker image.

**Features:**
- ✅ **Site Name & Logo** - Customize the site name and upload a custom logo
- ✅ **Favicon** - Upload a custom favicon
- ✅ **Color Palette** - Customize primary, secondary, accent, and UI colors
- ✅ **Typography** - Choose custom fonts from Google Fonts
- ✅ **Footer** - Custom footer text and links

**How It Works:**
1. Admin logs in and navigates to `/admin/settings`
2. Customizes branding in the admin panel (5 tabs: General, Colors, Typography, Footer, Email)
3. Changes apply **immediately** via `/api/theme.css` dynamic stylesheet
4. Settings stored in database (`app_settings` table)
5. Changes persist across container restarts

**Loading Strategy:**
- App shows loading screen while fetching settings from `/api/settings`
- Theme.css is injected dynamically via `useTheme` hook
- Hardcoded defaults used if API fails (graceful degradation)
- Logo, favicon, and document title update dynamically

**For Admin Panel Documentation:**
See the [Settings API reference](./docs/reference/api/settings.md) (`/api/settings/*` endpoints).

---

## 🛡️ Rate Limiting

The application includes comprehensive rate limiting to protect against abuse and ensure fair usage. Rate limits can be configured dynamically through the admin interface without server restarts.

### Default Rate Limits

| Endpoint Type | Default Limit | Window | Description |
|--------------|---------------|--------|-------------|
| General API | 100 requests | 15 min | All `/api/*` routes except `/api/health` |
| Authentication | 5 requests | 15 min | Login, session refresh and password change together (failed requests only) |
| User Creation | 3 requests | 1 hour | `POST /api/users` |
| Protected Endpoints | 60 requests | 15 min | Authenticated user endpoints |
| Scraper Endpoints | 10 requests | 15 min | Expensive scraping operations |
| Public Endpoints | 100 requests | 15 min | Public read endpoints (theaters, movies) |
| Health Check | 10 requests | 1 min | `/api/health` endpoint (requests from the server itself are exempt) |

Failed logins are also limited per account by the **login throttle**. It is set with the `LOGIN_THROTTLE_IP_MAX` and `LOGIN_THROTTLE_ACCOUNT_MAX` environment variables, not in the admin interface: see [Login throttle](./docs/reference/api/rate-limiting.md#login-throttle-per-account).

### Dynamic Configuration

Rate limits can be managed through the admin interface:

1. Navigate to `/admin?tab=ratelimits` (admin-only)
2. Adjust limits based on your needs
3. Changes take effect **immediately** (no restart required)
4. All changes are logged in the audit trail

**Features:**
- ✅ **Hot Reload** - Changes apply immediately via in-memory config refresh
- ✅ **Audit Trail** - Complete history of all changes with user attribution
- ✅ **Validation** - Enforced min/max constraints prevent misconfiguration
- ✅ **Permission-Based** - Granular permissions (read/update/reset/audit)

### Environment Variables

The server also reads `RATE_LIMIT_*` environment variables, but **the values in the database win**. The database is created with the default limits, so these variables have no effect in a normal installation: use the admin interface. See the [configuration reference](./docs/reference/api/rate-limiting.md#configuration).

### Key Features

**Authenticated User Bucketing:**
- Protected and scraper endpoints bucket by user ID (from JWT)
- Prevents a single user from exhausting rate limits for all users
- Falls back to IP-based bucketing for unauthenticated requests

**Health Check Protection:**
- Aggressive rate limiting (10 req/min) prevents resource exhaustion
- Requests from inside the container (loopback) are exempt, such as the Docker health check. Other Docker or Kubernetes addresses are limited
- Health checks don't count toward the general limit, so Kubernetes probes never use it up
- Response caching (5 seconds) reduces database load

**Smart Skip Logic:**
- Successful logins, session refreshes and password changes don't count toward the authentication limit

For API documentation, see the [rate limiting reference](./docs/reference/api/rate-limiting.md).

---

## 📚 Documentation

**📖 [Browse Full Documentation →](./docs/)**

> **Tip for AI Agents:** Use the `@docs-writer` OpenCode agent for all documentation tasks. It's specialized in maintaining our Divio-structured docs with automatic validation.

Our documentation is organized into the following categories:

### 🚀 [Getting Started](./docs/getting-started/)
New to Allo-Scrapper? Start here for quick setup and configuration.
- [Quick Start](./docs/getting-started/quick-start.md) - Get running in 5 minutes
- [Installation](./docs/getting-started/installation.md) - Detailed setup instructions
- [Configuration](./docs/getting-started/configuration.md) - Environment variables

### 📖 [Guides](./docs/guides/)
Step-by-step tutorials for common tasks.
- [**Deployment**](./docs/guides/deployment/) - Production deployment, Docker, backups, monitoring
- [**Development**](./docs/guides/development/) - Local setup, testing, contributing, CI/CD
- [**Administration**](./docs/guides/administration/) - Admin panel, white-label, user management

### 📋 [Reference](./docs/reference/)
Technical reference documentation.
- [**API**](./docs/reference/api/) - Complete REST API documentation
- [**Database**](./docs/reference/database/) - Schema and migrations
- [**Performance**](./docs/reference/performance.md) - Optimization and caching
- [**Scripts**](./docs/reference/scripts/) - Automation scripts
- [**Architecture**](./docs/reference/architecture/) - System design

### 🔧 [Troubleshooting](./docs/troubleshooting/)
Solutions to common issues.
- [Common Issues](./docs/troubleshooting/common-issues.md)
- [Database](./docs/troubleshooting/database.md) | [Docker](./docs/troubleshooting/docker.md) | [Networking](./docs/troubleshooting/networking.md) | [Scraper](./docs/troubleshooting/scraper.md)

### 📦 [Project](./docs/project/)
Project meta-documentation.
- [Changelog](./docs/project/changelog.md) - Version history
- [Security](./SECURITY.md) - Security policy and how to report a vulnerability
- [Contributing](./CONTRIBUTING.md) - Workflow, checks, merge and releases

---

## 🤝 Contributing

We welcome contributions! [CONTRIBUTING.md](./CONTRIBUTING.md) explains the whole workflow: issues and branches, commit conventions, the checks to run before pushing, how PRs are merged, and how releases and versioning work.

AI coding agents: see [AGENTS.md](./AGENTS.md).

---

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

## 💬 Support

- **Issues**: [GitHub Issues](https://github.com/PhBassin/allo-scrapper/issues)
- **Discussions**: [GitHub Discussions](https://github.com/PhBassin/allo-scrapper/discussions)
- **Documentation**: See [Documentation](#-documentation) section above

---

**Made with ❤️ for theater enthusiasts**
