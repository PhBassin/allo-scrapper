# 🎯 Scraper Troubleshooting

Scraping failures, parser errors, and debugging guide for Allo-Scrapper.

**Related Documentation:**
- [Scraper Configuration](../reference/scraper.md) - Scraper setup
- [API Reference](../reference/api/scraper.md) - Scraper API endpoints
- [Common Issues](./common-issues.md) - General troubleshooting

---

## Table of Contents

- [HTTP Errors](#http-errors)
- [Parser Failures](#parser-failures)
- [Input Validation Errors](#input-validation-errors)
- [Error Propagation](#error-propagation)
- [Progress Tracking](#progress-tracking)
- [Redis Queue Issues](#redis-queue-issues)
- [Browser Issues](#browser-issues)
- [Debugging](#debugging)
- [Common Error Messages](#common-error-messages)

---

## HTTP Errors

### Timeout Errors (60 seconds)

**Error:**

```
TimeoutError: page.goto: Timeout 60000ms exceeded
```

**Cause:** AlloCiné page took longer than 60 seconds to load.

**Configuration:** Playwright timeout set to 60 seconds in `fetchTheaterPage()`.

**Solution:**

```bash
# Check network connectivity
docker compose exec ics-web ping www.allocine.fr

# Check if AlloCiné is accessible
curl -I https://www.allocine.fr/
```

Then retry from **Admin → Theaters → Scraper tous les cinémas**.

**Note:** Timeout not configurable via environment variable.

---

### HTTP 403 Forbidden

**Error:**

```
Failed to fetch showtimes JSON for C0072 on 2026-03-05: 403 Forbidden
```

**Causes:**
1. AlloCiné blocking automated requests
2. Rate limiting (too many requests)
3. User-agent detection

**Solution:**

Increase the delays between requests, for example `SCRAPE_THEATER_DELAY_MS` to 5000 and `SCRAPE_MOVIE_DELAY_MS` to 1000: see [Apply Configuration](#apply-configuration). Then watch the logs:

```bash
docker compose logs -f ics-scraper | grep "Failed to fetch"
```

**⚠️ No automatic retry on 403** - scraper skips theater and continues.

---

### HTTP 404 Not Found

**Error:**

```
Failed to fetch showtimes JSON for C0072 on 2026-03-05: 404 Not Found
```

**Causes:**
1. Theater ID invalid or removed from AlloCiné
2. Date out of range (AlloCiné only shows ~2 weeks ahead)
3. URL structure changed

**Solution:**

```bash
# Verify theater exists on AlloCiné
curl https://www.allocine.fr/seance/salle_gen_csalle=C0072.html

# Check theater in database
docker compose exec ics-db psql -U postgres -d ics -c \
  "SELECT theater_id, name, url FROM theaters WHERE theater_id='C0072';"

# Remove invalid theater
# Log in first: see "curl setup" in docs/reference/api/auth.md for cookies.txt and $CSRF
curl -b cookies.txt -X DELETE http://localhost:3000/api/theaters/C0072 \
  -H "X-CSRF-Token: $CSRF"
```

---

### HTTP 429 Too Many Requests

**Behavior (Phase 1 - Implemented):**
- Scraper **detects HTTP 429** automatically
- Scrape **stops immediately** to avoid further rate limiting
- Report status set to `rate_limited` (not `failed`)
- Remaining theaters marked as "not attempted"

**What happens when 429 is detected:**

1. **Immediate shutdown**: Scraper stops the current and all remaining theaters
2. **Report marked**: Status changed from `running` → `rate_limited`
3. **Error details**: Error includes `error_type: "http_429"` and `http_status_code: 429`
4. **UI feedback**: Orange badge in admin panel with explanation

**If you see rate_limited status in reports:**

```bash
# Wait before retrying (recommended: 10-30 minutes)
# Check when last scrape ran
curl http://localhost:3000/api/reports?page=1 \
  -H "Authorization: Bearer <token>"
```

To avoid it next time, increase the delays, for example `SCRAPE_THEATER_DELAY_MS` to 10000 and `SCRAPE_MOVIE_DELAY_MS` to 2000: see [Apply Configuration](#apply-configuration).

After the cooldown period, retry from **Admin → Theaters → Scraper tous les cinémas**.

**Phase 2 (Planned - Not Yet Implemented):**
- Resume capability: Will scrape only theaters that were not attempted
- Exponential backoff: Automatic retry with increasing delays
- Per-theater tracking: Database records which theaters were attempted

**See also:** [Rate Limiting Guide](../guides/advanced/scraper-rate-limiting.md)

---

## Parser Failures

### HTML Structure Changes

**Error:**

```
Could not parse theater data JSON
Could not parse showtimes dates
```

**Cause:** AlloCiné changed HTML structure, breaking parser.

**Diagnosis:**

```bash
# Download current HTML to check structure
curl "https://www.allocine.fr/seance/salle_gen_csalle=C0072.html" > theater-page.html

# Check for data-theater attribute
grep 'data-theater' theater-page.html

# Check for data-showtimes-dates attribute  
grep 'data-showtimes-dates' theater-page.html
```

**Solution:** Parser update required in `server/src/services/scraper/theater-parser.ts`.

---

### Movie ID Extraction Failure

**Warning:**

```
Could not extract movie ID from: /movie/fichemovie-XXXXX.html
```

**Cause:** Movie link format changed on AlloCiné.

**Current expected format:**

```
/movie/fichemovie_gen_cmovie=12345.html
```

**Diagnosis:**

```bash
# Check movie links in downloaded HTML
grep -o 'href="/movie/[^"]*"' theater-page.html | head -10
```

**Impact:**
- Movie skipped (not inserted into database)
- Logged as warning
- Scraper continues to next movie

---

### Showtimes API Error Response

**Warning:**

```
Showtimes API returned error for C0072 on 2026-03-05
```

**Cause:** AlloCiné internal API returned `{"error": true}`.

**Possible reasons:**
1. Theater closed on that date
2. No showtimes available
3. Invalid date
4. API temporarily unavailable

**Behavior:**
- Returns empty array (no showtimes inserted)
- Logs warning
- Continues to next date

---

### Invalid Runtime/Rating Values

**Warning:**

```
Invalid runtime value detected: NaN
Invalid rating value detected: Infinity
Rating out of range (0-5): 6.7
```

**Cause:** AlloCiné returned non-numeric or out-of-range values.

**Behavior:**
- Sets field to `undefined` (becomes `NULL` in database)
- Logs warning
- Movie still inserted without that field

**Check affected movies:**

```bash
docker compose exec ics-db psql -U postgres -d ics -c \
  "SELECT title, duration_minutes, press_rating, audience_rating 
   FROM movies 
   WHERE duration_minutes IS NULL 
      OR press_rating IS NULL 
      OR audience_rating IS NULL 
   LIMIT 10;"
```

---

## Input Validation Errors

### Invalid Theater ID Format

**Error:**

```
Invalid theater ID format: C12345
```

**Valid formats:**
- `C` + 4-5 digits (e.g., `C0072`, `C12345`)
- `W` + 4-5 digits (e.g., `W7517`)
- `P` + 4-5 digits (e.g., `P1234`)

**Regex:** `/^[A-Z]\d{4,5}$/`

**Solution:**

```bash
# Extract theater ID from AlloCiné URL manually
# https://www.allocine.fr/seance/salle_gen_csalle=C0072.html
#                                              ^^^^^^
# Theater ID is C0072

# Or use API to add theater by URL (auto-extracts ID)
# Log in first: see "curl setup" in docs/reference/api/auth.md for cookies.txt and $CSRF
curl -b cookies.txt -X POST http://localhost:3000/api/theaters \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.allocine.fr/seance/salle_gen_csalle=C0072.html"}'
```

---

### Invalid Date Format

**Error:**

```
Invalid date format: 2026-3-5
Invalid date: 2026-02-30
```

**Required format:** `YYYY-MM-DD` (ISO 8601)

**Valid examples:**
- `2026-03-05` ✅
- `2026-12-31` ✅

**Invalid examples:**
- `2026-3-5` ❌ (month/day must be zero-padded)
- `2026-02-30` ❌ (invalid date)
- `05/03/2026` ❌ (wrong format)

---

### Invalid Movie ID

**Error:**

```
Invalid movie ID: -123
Invalid movie ID: abc
```

**Valid:** Positive integer (e.g., `12345`, `294421`)

---

### SSRF Protection

**Error:**

```
SSRF guard: unexpected host in constructed URL https://evil.com/...
Invalid Allocine URL. Must be https://www.allocine.fr/...
```

**Cause:** Application only allows requests to `www.allocine.fr`.

**This is a security feature** - cannot be disabled.

---

## Error Propagation

### Error Handling Strategy

**Movie-level error:**
```
Error processing movie "Dune: Part Two": ...
```
- **Logged** + **emitted** as `movie_failed` event
- **Recorded** on the date's attempt, which ends `partial` instead of `success`: the report's page lists the failed movies, and a Resume scrapes the whole date again
- **CONTINUES** to next movie
- Theater scrape NOT aborted

**Date-level error:**
```
Error scraping UGC Les Halles for 2026-03-05: ...
```
- **Logged** + **recorded** in summary
- **Emitted** as `date_failed` event
- **CONTINUES** to next date

**Theater metadata error:**
```
Failed to load theater metadata for UGC Les Halles: ...
```
- **Logged** + **recorded** in summary
- **SKIPS entire theater**
- Continues to next theater

**System error:**
```
Fatal error: ...
```
- **Logged** + **recorded** in summary
- **ABORTS entire scrape**
- Browser closed, cleanup performed

---

### Partial Failure Behavior

**Scenario:** Scraping 3 theaters, 7 days each.

**Example failure:**
- Theater 1: 5 successful dates, 2 failed dates → **SUCCESS** (partial)
- Theater 2: Metadata load failed → **SKIPPED** (entire theater)
- Theater 3: 7 successful dates → **SUCCESS**

**Result:**
- 2 theaters processed
- 1 theater skipped
- 12 successful dates
- 2 failed dates

---

## Progress Tracking

### SSE Connection

**Endpoint:** `GET /api/scraper/progress`

**Test connection:**

```bash
# Connect to progress stream
curl -N http://localhost:3000/api/scraper/progress

# Expected heartbeat (every 15 seconds)
: heartbeat

# Expected events during scrape
event: theater_started
data: {"type":"theater_started","theater_name":"UGC Ciné Cité Les Halles"}

event: date_started
data: {"type":"date_started","theater_name":"UGC Ciné Cité Les Halles","date":"2026-03-05"}

event: movie_scraped
data: {"type":"movie_scraped","movie_title":"Dune: Part Two","showtime_count":8}

event: movie_failed
data: {"type":"movie_failed","movie_title":"Unknown","error":"Parser error"}

event: date_completed
data: {"type":"date_completed","theater_name":"UGC Ciné Cité Les Halles","date":"2026-03-05"}
```

---

### No Events Received

**Possible causes:**

1. **No active scrape:**

```bash
# Check scraper status; needs a login, see docs/reference/api/auth.md#curl-setup
curl -b cookies.txt http://localhost:3000/api/scraper/status

# Response if idle:
# {"success":true,"data":{"isRunning":false,"latestReport":{"id":42,"status":"success",...}}}
```

2. **SSE client buffering:**
   - Check reverse proxy configuration
   - Add `proxy_buffering off;` to nginx

3. **Client timeout:**
   - Heartbeat sent every 15 seconds
   - Client must handle keep-alive

---

### Connection Drops

**Behavior:**
- Disconnected clients **removed silently**
- No automatic reconnection
- No error emitted to remaining clients

**Client responsibility:**
- Detect connection drop
- Reconnect manually
- Handle reconnection logic

**Example (JavaScript):**

```javascript
function connectSSE() {
  const eventSource = new EventSource('/api/scraper/progress');
  
  eventSource.onerror = () => {
    eventSource.close();
    setTimeout(connectSSE, 5000);  // Reconnect after 5s
  };
}
```

---

## Redis Queue Issues

### Job Parsing Failure (Microservice Mode)

**Error in scraper logs:**

```
[RedisJobConsumer] Failed to parse job
```

**Cause:** Invalid JSON in Redis queue.

**Behavior:**
- Job skipped
- Error logged
- Consumer continues to next job

**Check Redis queue:**

```bash
# View pending jobs
docker compose exec ics-redis redis-cli LRANGE scraper:jobs 0 -1

# Clear queue (if corrupted)
docker compose exec ics-redis redis-cli DEL scraper:jobs
```

---

### Handler Failure

**Error:**

```
[RedisJobConsumer] Job handler failed: Error: ...
```

**Cause:** Exception during job execution.

**Behavior:**
- Error logged with full context
- Job NOT re-queued (lost)
- Consumer continues to next job

**⚠️ No automatic retry** for failed jobs.

---

### Redis Connection Loss

**Error:**

```
Error: connect ECONNREFUSED 127.0.0.1:6379
```

**Cause:** Redis not running or wrong `REDIS_URL`.

**Solution:**

```bash
# Check Redis status
docker compose ps ics-redis

# Check environment variable
cat .env | grep REDIS_URL

# Should be:
REDIS_URL=redis://ics-redis:6379  # Not localhost!

# Test connection
docker compose exec ics-redis redis-cli ping
# Expected: PONG

# Restart scraper microservice
docker compose restart ics-scraper
```

**⚠️ No automatic reconnection** - scraper must be restarted.

---

### Queue Polling Error Loop

**Error in logs:**

```
[RedisJobConsumer] Error polling queue: ...
```

**Behavior:**
- 1-second pause before retry
- Prevents tight error loop
- Continues polling after pause

---

## Browser Issues

### Playwright Browser Crashes

**Error:**

```
Browser closed unexpectedly
```

**Cause:** Browser process crashed or OOM killed.

**Behavior:**
- Browser relaunched on next request
- Shared browser instance managed by `getBrowser()`

**Manual cleanup:**

```javascript
// In code (not user-accessible)
await closeBrowser();  // Closes shared browser instance
```

**Check logs:**

```bash
docker compose logs ics-web | grep -i playwright
docker compose logs ics-web | grep -i chromium
```

---

### Memory Issues

**Symptoms:**
- Slow scraping
- Browser crashes
- Container killed (OOMKilled)

**Check memory:**

```bash
# Container memory usage
docker stats ics-web

# Check if OOM killed
docker inspect ics-web --format='{{.State.OOMKilled}}'
```

**Solution:**

```bash
# Add memory limits to docker-compose.yaml
services:
  ics-web:
    deploy:
      resources:
        limits:
          memory: 2G

# Or increase Docker Desktop memory limit
# Settings > Resources > Memory > 4GB+
```

**⚠️ No memory safeguards in scraper code** - can exhaust available memory.

---

### Browser Context Cleanup

**How it works:**
- New context created per `fetchTheaterPage()` call
- Context closed in `finally` block
- Shared browser instance reused

**Manual verification:**

```bash
# Check running Chromium processes
docker compose exec ics-web ps aux | grep chromium
```

---

## Debugging

### Check Scraper Status

```bash
# Get current scraper status; needs a login, see docs/reference/api/auth.md#curl-setup
curl -b cookies.txt http://localhost:3000/api/scraper/status

# Response examples:

# Idle:
# {"success":true,"data":{"isRunning":false,"latestReport":{"id":42,"status":"success",...}}}

# Active (follow the progress with /api/scraper/progress):
# {"success":true,"data":{"isRunning":true,"latestReport":{"id":43,"status":"running",...}}}
```

---

### Monitor Progress (SSE)

```bash
# Real-time progress stream
curl -N http://localhost:3000/api/scraper/progress

# Or with event parsing
curl -N http://localhost:3000/api/scraper/progress 2>&1 | \
  grep -E "^(event:|data:)"
```

---

### View Scraper Logs

```bash
# In-process mode (default)
docker compose logs -f ics-web | grep -i scrap

# Microservice mode
docker compose logs -f ics-scraper

# Filter for errors
docker compose logs ics-web | grep -E "(Error|Failed|Warning)"
```

---

### Test Single Theater Scrape

For one theater, use the commands of [Common Issues](./common-issues.md#problem-theater-specific-scraping-fails). For all theaters, use **Admin → Theaters → Scraper tous les cinémas**.

---

### Check Scrape History

```bash
# View recent scrape reports
curl http://localhost:3000/api/reports \
  -H "Authorization: Bearer <token>"

# Database query for scrape history
docker compose exec ics-db psql -U postgres -d ics -c \
  "SELECT id, theater_id, scraped_at, status, movies_count, showtimes_count 
   FROM scrape_reports 
   ORDER BY scraped_at DESC 
   LIMIT 10;"
```

---

### Verify Scraped Data

```bash
# Check theaters
docker compose exec ics-db psql -U postgres -d ics -c \
  "SELECT theater_id, name, address FROM theaters;"

# Check movies
docker compose exec ics-db psql -U postgres -d ics -c \
  "SELECT id, title, duration_minutes FROM movies LIMIT 10;"

# Check showtimes
docker compose exec ics-db psql -U postgres -d ics -c \
  "SELECT s.id, c.name, f.title, s.showtime_datetime 
   FROM showtimes s 
   JOIN theaters c ON s.theater_id = c.theater_id 
   JOIN movies f ON s.movie_id = f.id 
   ORDER BY s.showtime_datetime DESC 
   LIMIT 10;"
```

---

## Common Error Messages

### Validation Errors

```
Invalid theater ID format: C12345
Invalid date format: 2026-3-5
Invalid date: 2026-02-30
Invalid movie ID: -123
Invalid Allocine URL. Must be https://www.allocine.fr/...
Could not extract theater ID from URL. URL format should be like https://www.allocine.fr/seance/...
SSRF guard: unexpected host in constructed URL https://example.com/...
```

---

### HTTP Errors

```
Failed to fetch showtimes JSON for C0072 on 2026-03-05: 403 Forbidden
Failed to fetch showtimes JSON for C0072 on 2026-03-05: 404 Not Found
Failed to fetch movie page 12345: 500 Internal Server Error
TimeoutError: page.goto: Timeout 60000ms exceeded
```

---

### Parser Warnings

```
Could not parse theater data JSON
Could not parse showtimes dates
Could not extract movie ID from: /movie/fichemovie-XXXXX.html
Showtimes API returned error for C0072 on 2026-03-05
Invalid runtime value detected: NaN
Invalid rating value detected: Infinity
Rating out of range (0-5): 6.7
```

---

### System Errors

```
Theater with ID C0072 not found in configuration
Theater not found in database: C0072
Theater not configured for scraping: C0072
A scrape is already in progress
Error parsing movie card: SyntaxError: Unexpected token
Error scraping UGC Les Halles for 2026-03-05: TimeoutError
Error processing movie "Dune: Part Two": TypeError: Cannot read property
Failed to load theater metadata for UGC Les Halles: 404 Not Found
Fatal error: Database connection lost
```

---

### Redis Errors (Microservice Mode)

```
[RedisClient] Failed to parse progress event
[RedisJobConsumer] Failed to parse job
[RedisJobConsumer] Job handler failed: Error: ...
[RedisJobConsumer] Error polling queue: connect ECONNREFUSED
```

---

## Environment Variables

### Scraper Configuration

```
# First day to scrape: weekly (last Wednesday), from_today,
# or from_today_limited (today, until next Tuesday)
SCRAPE_MODE=weekly

# Number of days to scrape (1-14)
SCRAPE_DAYS=7

# Delay between theaters (milliseconds)
SCRAPE_THEATER_DELAY_MS=3000

# Delay between movie detail fetches (milliseconds)
SCRAPE_MOVIE_DELAY_MS=500

# Redis connection (for microservice mode)
REDIS_URL=redis://ics-redis:6379
```

> **Note:** As of v4.x, the scraper microservice is always included in `docker-compose.yaml` — the `USE_REDIS_SCRAPER` flag has been removed. Scraping always dispatches via Redis.

---

### Apply Configuration

`docker-compose.yaml` does not pass these variables from `.env`. Set them in that file, under `environment:` of `ics-scraper` (manual scrapes) **and** `ics-scraper-cron` (scheduled scrapes); some are already there:

```yaml
  ics-scraper:
    environment:
      SCRAPE_THEATER_DELAY_MS: "5000"
```

Then recreate the two containers (read [Apply a Change](../getting-started/configuration.md#apply-a-change) first: `deploy/` servers, and how to keep this change after an update):

```bash
docker compose up -d ics-scraper ics-scraper-cron
```

---

## Metrics (Microservice Mode Only)

**Prometheus metrics endpoint:** `http://localhost:9091/metrics`

**Available metrics:**

```
# Total scrape jobs
scrape_jobs_total{status="success|failure",trigger="manual|cron"}

# Scrape duration per theater
scrape_duration_seconds{theater="C0072"}

# Movies scraped per theater
movies_scraped_total{theater="C0072"}

# Showtimes scraped per theater
showtimes_scraped_total{theater="C0072"}
```

**Query metrics:**

```bash
# View metrics
curl http://localhost:9091/metrics

# Filter for scrape jobs
curl http://localhost:9091/metrics | grep scrape_jobs_total
```

---

## Related Documentation

- [Scraper Configuration](../reference/scraper.md) - Configuration guide
- [Scraper API](../reference/api/scraper.md) - API endpoints
- [Database Troubleshooting](./database.md) - Database issues
- [Docker Troubleshooting](./docker.md) - Container issues
- [Common Issues](./common-issues.md) - General troubleshooting

---

[← Back to Troubleshooting](./README.md)
