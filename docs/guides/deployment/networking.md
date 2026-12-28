# Network Access & CORS

Guide for accessing the application from external devices (LAN/network access).

**Related Guides:**
- [Production Deployment](./production.md) - Production setup
- [Docker Setup](./docker.md) - Container management
- [../../getting-started/configuration.md](../../getting-started/configuration.md) - Environment variables

---

## Table of Contents

- [Overview](#overview)
- [Accessing from Another Machine](#accessing-from-another-machine)
- [How It Works](#how-it-works)
- [Development Mode](#development-mode)
- [Port Forwarding (Internet Access)](#port-forwarding-internet-access)
- [Custom Domain](#custom-domain)
- [Reverse Proxies and Client IPs](#reverse-proxies-and-client-ips)
- [Troubleshooting](#troubleshooting)
- [Testing Network Access](#testing-network-access)

---

## Overview

The application can be accessed from other devices on your local network (LAN access).

**Key Requirements:**
1. **Find your server's IP address**
2. **Update CORS configuration** to allow the IP
3. **Access from browser** using the server's IP

---

## Accessing from Another Machine

### When Running via Docker

**Step 1: Find your server's IP address**

```bash
# On Linux
hostname -I
# or
ip addr show | grep "inet "

# On macOS
ipconfig getifaddr en0  # for Wi-Fi
ipconfig getifaddr en1  # for Ethernet

# Example output: 192.168.1.100
```

---

**Step 2: Update CORS configuration**

CORS (Cross-Origin Resource Sharing) must allow the origin that browsers use to reach the app.

In `.env`, add your server's LAN IP to `ALLOWED_ORIGINS`, and the two settings that plain HTTP needs at any address other than localhost:

```
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000
NODE_ENV=development
COOKIE_SECURE=false
```

**⚠️ `NODE_ENV=development` and `COOKIE_SECURE=false` are for plain HTTP on a network you trust.** Without the first, the browser asks for the page's files over HTTPS and shows a blank page; without the second, it drops the session cookies and the login does not hold. With them, passwords and session cookies cross the network unencrypted, server errors show their details, and the logs are no longer JSON (the monitoring stack needs JSON).

**Before you switch to HTTPS or open the app to the Internet, remove these two lines and apply the change**: the app would work with them, but without these protections. For HTTPS, see [Custom Domain](#custom-domain).

Up to version 4.10.1, reloading the page still logs you out over plain HTTP.

Then, after reading [Apply a Change](../../getting-started/configuration.md#apply-a-change) (`deploy/` servers, first admin password), recreate the container:

```bash
docker compose up -d ics-web
```

---

**Step 3: Access from another device**

On the other device (phone, tablet, another computer), open a browser and navigate to:

```
http://192.168.1.100:3000
```

---

## How It Works

- **Production (Docker)**: The React frontend is served by the same Express server that hosts the API on port 3000
- **API calls use relative paths** (`/api/movies`) instead of absolute URLs like `http://localhost:3000/api/movies`
- **Works with any hostname**: `localhost`, LAN IP (`192.168.x.x`), or custom domain name
- **CORS must include the origin** that browsers use to reach the app (the full URL including protocol)

### Architecture

```
┌─────────────────────────────────────┐
│  Browser on Device A                │
│  http://192.168.1.100:3000          │
└──────────────┬──────────────────────┘
               │ HTTP GET /
               │ HTTP GET /api/movies
               ▼
┌─────────────────────────────────────┐
│  Server (192.168.1.100:3000)        │
│  ┌─────────────────────────────────┐│
│  │ Express Server                  ││
│  │ - Serves React SPA (/)          ││
│  │ - Serves API (/api/*)           ││
│  │ - CORS check: allowed origins   ││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

### CORS Flow

1. Browser makes request from `http://192.168.1.100:3000`
2. Request includes `Origin: http://192.168.1.100:3000` header
3. Server checks if origin is in `ALLOWED_ORIGINS`
4. If allowed, server responds with `Access-Control-Allow-Origin: http://192.168.1.100:3000`
5. Browser allows the response

**Note:** CORS is a security feature that prevents unauthorized cross-origin requests. The origin must match exactly (including protocol and port).

---

## Development Mode

When running `npm run dev` for local development:

**Services:**
- **Frontend**: `http://localhost:5173` (Vite dev server with hot-reload)
- **Backend API**: `http://localhost:3000` (Express server)
- **PostgreSQL** on port 5432, and **Redis** on port 6379 (`127.0.0.1` only)

The ports come from `CLIENT_PORT`, `SERVER_PORT`, `POSTGRES_PORT` and `REDIS_PORT` in `.env`. The scraper is not started.

**Proxy:**
- The browser only talks to Vite, which forwards `/api/*` requests to the `server` container
- Outside Docker (`cd client && npm run dev`), Vite forwards them to `http://localhost:3000`; set `API_PROXY_TARGET` to change it

**CORS:**
- `http://localhost:<CLIENT_PORT>` and `http://127.0.0.1:<CLIENT_PORT>` are always allowed; `ALLOWED_ORIGINS` in `.env` adds other origins
- With `CLIENT_PORT=80`, set `ALLOWED_ORIGINS=http://localhost`: browsers leave port 80 out of the origin
- Outside Docker, `ALLOWED_ORIGINS` must include `http://localhost:5173`

---

### LAN Access in Dev Mode

```bash
# Find your IP
ipconfig getifaddr en0  # macOS
hostname -I             # Linux

# Update .env
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:5173,http://192.168.1.100:5173,http://192.168.1.100:3000

# With the Docker stack: Vite already listens on the network, run it again to apply .env
npm run dev

# Outside Docker: restart Vite, bound to 0.0.0.0
cd client
npm run dev -- --host

# Access from another device
# http://192.168.1.100:5173
```

**Note:** Outside Docker, Vite dev server must be started with `--host` flag to bind to `0.0.0.0` instead of `localhost`:

```bash
# In client/package.json
{
  "scripts": {
    "dev": "vite --host"
  }
}
```

---

## Port Forwarding (Internet Access)

To access the application from outside your local network (e.g., from a mobile phone on cellular data), you need to set up port forwarding on your router.

**⚠️ Do not forward port 3000.** Over plain HTTP, passwords and session cookies would cross the Internet unencrypted. Use HTTPS, on ports 80 and 443.

1. Find your public IP (`curl ifconfig.me`) and point your domain's DNS to it
2. In your router admin panel (usually `192.168.1.1` or `192.168.0.1`), under "Port Forwarding" or "Virtual Server", forward external ports `80` and `443` to the same ports of the server (e.g. `192.168.1.100`). The HTTPS certificate cannot be issued before this
3. Set up HTTPS. Recommended: follow [`deploy/`](../../../deploy/README.md), which includes the reverse proxy and the certificate ([move your installation](../../../deploy/README.md#move-an-existing-installation) if the app is already installed). If you already use nginx, see [HTTPS/SSL Setup](./production.md#httpsssl-setup)
4. Open `https://theater.example.com` from outside your network

---

## Custom Domain

If you have a custom domain (e.g., `theater.example.com`), you can use it instead of IP addresses.

**Requirements:**
- Domain DNS points to your server's IP
- Reverse proxy (nginx, Caddy) handles HTTPS
- CORS includes the domain
- `NODE_ENV=development` and `COOKIE_SECURE=false` are removed from `.env`, if you [set them for plain HTTP](#accessing-from-another-machine)

In `.env` (the reverse proxy forwards requests to `localhost:3000`):

```
ALLOWED_ORIGINS=http://localhost:3000,https://theater.example.com
```

See [HTTPS/SSL Setup](./production.md#httpsssl-setup) for the reverse proxy.

---

## Reverse Proxies and Client IPs

Rate limits (login included) are keyed on the client IP. When a request goes through a reverse proxy, the server only sees the proxy's address, and the real client IP is in the `X-Forwarded-For` header the proxy adds. Any client can send that header too, so by default the server ignores it and uses the address of the connection itself. `TRUST_PROXY` tells it which proxies to believe.

| Setup | `TRUST_PROXY` |
|---|---|
| No reverse proxy: clients reach port 3000 directly | leave unset (`false`) |
| One reverse proxy (nginx, Caddy, Traefik) on the host or in Docker, and port 3000 reachable only through it | `1` |
| A chain of proxies, e.g. Cloudflare in front of nginx | the number of proxies (`2`), or the address of every hop |

```
# .env: nginx on the host in front of the app
TRUST_PROXY=1
```

```yaml
# docker-compose.yaml: only the host, so only nginx, can reach port 3000
    ports:
      - "127.0.0.1:3000:3000"
```

After these two changes, [apply the change](../../getting-started/configuration.md#apply-a-change). The same section says how to keep this port after an update: `deploy-update.sh` puts back `3000:3000`, which makes port 3000 public again.

Notes:

- **Upgrading?** Earlier versions always trusted one hop. If you run behind a reverse proxy, set `TRUST_PROXY` when you upgrade. Until you do, every client shares the proxy's IP: one rate-limit bucket, so a few failed logins can lock everyone out. The server logs a warning the first time it ignores an `X-Forwarded-For` header.
- **Keep port 3000 private behind a proxy.** A hop count trusts the nearest hops whatever their address, so a client that reaches port 3000 directly could forge its IP. Publish the port on `127.0.0.1` only, or not at all when the proxy runs in the same Docker network. Docker-published ports bypass UFW.
- **List every hop.** With a list of addresses, the server reads `X-Forwarded-For` from right to left and stops at the first address not listed. Listing only Cloudflare's ranges stops at your local nginx, and every client gets the nginx IP. Include the local proxy too (its IP, or `loopback` for a proxy on the same host without Docker).
- **Keywords match LAN clients.** `loopback`, `linklocal` and `uniquelocal` trust whole ranges (`uniquelocal` is `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`). A client on your LAN has such an address, so it is trusted too and can forge its IP. Prefer a hop count or exact addresses.
- **Make the proxy append, not replace.** With nginx, use `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, so the entry the proxy adds is the last one and fake entries sent by the client are ignored.
- **Avoid `true`.** It trusts every hop, so any client can forge its IP.
- An invalid value stops the server at startup with an explicit error.

---

## Troubleshooting

### Problem: "Network Error" or "Failed to fetch" in browser

**Symptoms:**
- Homepage loads but shows "Failed to load data" or network errors
- Browser console shows network errors

**Solution:**

```bash
# 1. Verify CORS configuration includes your server IP
cat .env | grep ALLOWED_ORIGINS
# Should show: ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000

# 2. If missing, add your server IP
echo "ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000" >> .env
```

Then, after reading [Apply a Change](../../getting-started/configuration.md#apply-a-change) (`deploy/` servers, first admin password), recreate the container:

```bash
docker compose up -d ics-web
```

Clear the browser cache and reload the page. If it stays blank, or the login does not hold, see the settings for plain HTTP in [Step 2](#accessing-from-another-machine).

**Verify the fix:**
- Open browser DevTools (F12)
- Go to Network tab
- Reload the page
- Check API requests - they should use your server's IP (e.g., `http://192.168.1.100:3000/api/movies`)
- NOT `http://localhost:3000/api/movies`

---

### Problem: CORS error in browser console

**Error message:**
```
Access to fetch at 'http://192.168.1.100:3000/api/movies' from origin 
'http://192.168.1.100:3000' has been blocked by CORS policy
```

**Solution:**

In `.env`, add the origin shown in the error message (including `http://`) to `ALLOWED_ORIGINS`:

```
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000
```

Then, after reading [Apply a Change](../../getting-started/configuration.md#apply-a-change) (`deploy/` servers, first admin password), recreate the container:

```bash
docker compose up -d ics-web
```

**Multiple IPs:**

If you access the server from multiple IPs (e.g., localhost + two LAN IPs), add all of them:

```bash
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000,http://10.0.0.50:3000
```

---

### Problem: Cannot connect to server from another device

**Checklist:**

**1. Verify server is accessible:**
```bash
# From the other device
ping 192.168.1.100
```

---

**2. Check firewall:** Ensure port 3000 is open on the server
```bash
# On Linux (Ubuntu/Debian)
sudo ufw status
sudo ufw allow 3000/tcp

# On macOS
# System Preferences → Security & Privacy → Firewall → Firewall Options
# Allow incoming connections for Docker or the app
```

---

**3. Verify Docker container is running:**
```bash
docker compose ps
# Should show ics-web as "running"
```

---

**4. Test API directly:**
```bash
# From the other device
curl http://192.168.1.100:3000/api/health
# Should return: {"status":"ok","timestamp":"..."}
```

---

**5. Check network connectivity:**
```bash
# Ensure both devices are on the same network
# Check router settings for client isolation (should be disabled)
```

---

### Problem: Works on localhost but not on LAN IP

**Cause:** the default settings only allow `http://localhost:3000`, or HTTPS

**Solution:** follow [Step 2 of Accessing from Another Machine](#accessing-from-another-machine).

---

### Problem: Port 3000 already in use

**Symptoms:**
- Docker fails to start with "port is already allocated" error

**Solution:**

```bash
# Find process using port 3000
lsof -i :3000

# Kill the process
kill -9 <PID>

# Or change the port in docker-compose.yaml
# ports:
#   - "3001:3000"  # Map to port 3001 instead

# Update ALLOWED_ORIGINS accordingly
ALLOWED_ORIGINS=http://localhost:3001,http://192.168.1.100:3001
```

---

## Testing Network Access

### Quick Test Script

```bash
#!/bin/bash
# test-network-access.sh

SERVER_IP="192.168.1.100"
PORT="3000"

echo "Testing network access to $SERVER_IP:$PORT"

# Test 1: Ping
echo "1. Ping server..."
ping -c 3 $SERVER_IP

# Test 2: Port connectivity
echo "2. Test port $PORT..."
nc -zv $SERVER_IP $PORT

# Test 3: Health check
echo "3. Health check..."
curl -s http://$SERVER_IP:$PORT/api/health | jq

# Test 4: Movies endpoint
echo "4. Movies endpoint..."
curl -s http://$SERVER_IP:$PORT/api/movies | jq '.success'

echo "All tests complete!"
```

**Usage:**
```bash
chmod +x test-network-access.sh
./test-network-access.sh
```

---

### Manual Testing

```bash
# From another device on the network

# 1. Ping test
ping 192.168.1.100

# 2. Port test
telnet 192.168.1.100 3000
# or
nc -zv 192.168.1.100 3000

# 3. API test
curl http://192.168.1.100:3000/api/health

# 4. Browser test
# Open http://192.168.1.100:3000 in a browser
```

---

## CORS Configuration Reference

### Environment Variable

```bash
# .env
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000
```

### Format

- Comma-separated list
- Include protocol (`http://` or `https://`)
- Include port if not default (80 for HTTP, 443 for HTTPS)
- No trailing slashes
- No spaces

### Examples

```
# Local only
ALLOWED_ORIGINS=http://localhost:3000

# Local + LAN
ALLOWED_ORIGINS=http://localhost:3000,http://192.168.1.100:3000

# Production with custom domain
ALLOWED_ORIGINS=https://theater.example.com

# Development mode (Vite + Express)
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:5173

# Development mode with LAN access
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:5173,http://192.168.1.100:3000,http://192.168.1.100:5173
```

---

## Security Considerations

### 1. CORS is not authentication

CORS only controls which origins can make requests from browsers. It does not prevent:
- Direct API access via curl/Postman
- Server-to-server requests
- Malicious scripts on allowed origins

### 2. Use HTTPS in production

Always use HTTPS for production deployments:
```bash
ALLOWED_ORIGINS=https://theater.example.com
```

### 3. Be specific with allowed origins

Avoid wildcards (`*`) in production:
```bash
# Bad (allows all origins)
ALLOWED_ORIGINS=*

# Good (specific origins)
ALLOWED_ORIGINS=https://theater.example.com,https://www.theater.example.com
```

### 4. Limit network exposure

- Use firewall rules to restrict access
- Consider VPN for remote access
- Use reverse proxy with authentication
- Enable rate limiting, and check `TRUST_PROXY` matches your setup (see [Reverse Proxies and Client IPs](#reverse-proxies-and-client-ips))

---

## Related Documentation

- [Production Deployment](./production.md) - Custom domain and HTTPS setup
- [Docker Setup](./docker.md) - Container management
- [../../getting-started/configuration.md](../../getting-started/configuration.md) - Environment variables
- [Network Troubleshooting](../../troubleshooting/networking.md) - Network issues

---

[← Back to Documentation](../../README.md)
