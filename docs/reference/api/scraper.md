# Scraper API

**Note:** This API uses Server-Sent Events (SSE) for real-time progress monitoring.

## Scraper

### Trigger Manual Scrape

```http
POST /api/scraper/trigger
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:trigger`; with a `theaterId`, `scraper:trigger_single` is enough

**Request Body (optional):**
```json
{
  "theaterId": "C0153",  // Optional: scrape only this theater (must exist in database)
  "movieId": 12345       // Optional: scrape only this movie
}
```

**Behavior:**
- No parameters → Full scrape (all theaters, all movies, all dates)
- `theaterId` only → Scrape this theater (all movies, all dates for this theater)
- `movieId` only → Scrape this movie (all theaters showing this movie)
- Both `theaterId` and `movieId` → Scrape this movie at this specific theater only

**Response (200 — started):**

```json
{
  "success": true,
  "data": {
    "reportId": 43,
    "message": "Scrape job queued for microservice",
    "queueDepth": 2
  }
}
```

**Response Fields:**
- `reportId` - Unique scrape report ID (can be used to track progress in database)
- `message` - Human-readable status message
- `queueDepth` - Number of jobs in the Redis queue after this job was added

**Response (404 — theater not found):**
```json
{
  "success": false,
  "error": "Theater not found: CXXXX"
}
```

**Response (409 — already running):**
```json
{
  "success": false,
  "error": "A scrape is already in progress",
  "data": {
    "current_scrape": {
      "started_at": "2024-02-15T10:00:00.000Z",
      "trigger_type": "manual"
    }
  }
}
```

**Examples:**

Log in first: see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`.

```bash
# Full scrape (all theaters, all movies)
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF"

# Theater-specific scrape (C-prefix)
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"theaterId": "C0153"}'

# Theater-specific scrape (W-prefix)
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"theaterId": "W7515"}'

# Movie-specific scrape
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"movieId": 12345}'

# Combined: scrape specific movie at specific theater
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/trigger \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"theaterId": "C0153", "movieId": 12345}'
```

---

### Get Scraper Status

```http
GET /api/scraper/status
```

**Authentication:** Required (Bearer token), without any specific permission

**Response (200 — success):**
```json
{
  "success": true,
  "data": {
    "isRunning": false,
    "latestReport": {
      "id": 42,
      "completed_at": "2024-02-15T10:15:23.000Z",
      "status": "success"
    }
  }
}
```

**Response Fields:**
- `isRunning` - Whether any report is `queued` or `running`, not only the latest one. Dead runs and lost jobs are closed first (see [Reports API](./reports.md#get-scrape-reports))
- `latestReport` - Most recent scrape report from database, whatever its status (absent before the first scrape)

**Example:**
```bash
curl -b cookies.txt http://localhost:3000/api/scraper/status
```

---

### Watch Scrape Progress (SSE)

```http
GET /api/scraper/progress
```

Opens a persistent Server-Sent Events connection. All previously accumulated events are replayed to new clients, then new events are streamed in real time. A heartbeat (`: heartbeat`) is sent every 15 seconds to keep the connection alive.

**Response Headers:**
- `Content-Type: text/event-stream`
- `Cache-Control: no-cache`
- `Connection: keep-alive`
- `X-Accel-Buffering: no`

**Event Format:**

All events are sent as plain `data:` lines (no named `event:` field). Each line is a JSON object with a `type` discriminator:

```
data: {"type":"started","total_theaters":3,"total_dates":7}

data: {"type":"theater_started","theater_name":"Épée de Bois","theater_id":"W7504","index":1}

data: {"type":"date_started","date":"2026-02-19","theater_name":"Épée de Bois"}

data: {"type":"movie_started","movie_title":"Mon Movie","movie_id":123456}

data: {"type":"movie_completed","movie_title":"Mon Movie","showtimes_count":5}

data: {"type":"movie_failed","movie_title":"Mon Movie","error":"HTTP 404"}

data: {"type":"date_completed","date":"2026-02-19","movies_count":12}

data: {"type":"date_failed","date":"2026-02-19","theater_name":"Épée de Bois","error":"HTTP 503"}

data: {"type":"theater_completed","theater_name":"Épée de Bois","total_movies":42}

data: {"type":"completed","summary":{"total_theaters":3,"successful_theaters":3,"failed_theaters":0,"total_movies":87,"total_showtimes":412,"total_dates":7,"duration_ms":34210,"errors":[]}}

data: {"type":"failed","error":"Fatal error message"}
```

**Event Types:**

| Type | Emitted | Payload fields |
|------|---------|----------------|
| `started` | Once at start | `total_theaters`, `total_dates` |
| `theater_started` | Per theater | `theater_name`, `theater_id`, `index` |
| `date_started` | Per theater × date | `date`, `theater_name` |
| `movie_started` | Per movie | `movie_title`, `movie_id` |
| `movie_completed` | Per movie (success) | `movie_title`, `showtimes_count` |
| `movie_failed` | Per movie (error) | `movie_title`, `error` |
| `date_completed` | Per date (success) | `date`, `movies_count` |
| `date_failed` | Per date (error) | `date`, `theater_name`, `error` |
| `theater_completed` | Per theater (≥1 date ok) | `theater_name`, `total_movies` |
| `completed` | Once on success | `summary` (ScrapeSummary object) |
| `failed` | Once on fatal error | `error` |

**Rate Limit Handling:**

When the scraper detects an HTTP 429 (Too Many Requests) response from the source server:
1. The scrape stops immediately to avoid further rate limiting
2. Status is set to `rate_limited` instead of `failed`
3. A `theater_failed` event is emitted with error_type `http_429`
4. The final `completed` event includes `"status": "rate_limited"` in the summary

**Example Rate Limited Summary:**
```json
{
  "type": "completed",
  "summary": {
    "total_theaters": 10,
    "successful_theaters": 3,
    "failed_theaters": 7,
    "total_movies": 45,
    "total_showtimes": 212,
    "total_dates": 7,
    "duration_ms": 12340,
    "status": "rate_limited",
    "errors": [{
      "theater_name": "Example Theater",
      "theater_id": "C0123",
      "date": "2026-03-24",
      "error": "HTTP 429 Too Many Requests",
      "error_type": "http_429",
      "http_status_code": 429
    }]
  }
}
```

**Example:**
```bash
curl -N http://localhost:3000/api/scraper/progress
```

**JavaScript Example:**
```javascript
const eventSource = new EventSource('http://localhost:3000/api/scraper/progress');

// All events arrive via onmessage (no named event: field)
eventSource.onmessage = (e) => {
  const data = JSON.parse(e.data);
  console.log('Event:', data.type, data);

  if (data.type === 'completed') {
    console.log('Scraping complete:', data.summary);
    eventSource.close();
  }
  if (data.type === 'failed') {
    console.error('Scraping failed:', data.error);
    eventSource.close();
  }
};

eventSource.onerror = (err) => {
  console.error('SSE connection error:', err);
  eventSource.close();
};
```

---

### Resume a Scrape

```http
POST /api/scraper/resume/:reportId
```

**Authentication:** Required (Bearer token)
**Permission:** `scraper:trigger`

**Parameters:**
- `reportId` (integer): ID of the parent report to resume. It must be finished, have at least one attempt in `partial`, `failed`, `rate_limited` or `not_attempted`, and not have been resumed yet.

**Description:** Creates a child report that retries only the theater/date pairs the parent report left in `partial`, `failed`, `rate_limited` or `not_attempted`. The child links to the parent via `parent_report_id`. A report is resumed **at most once**: to go on, resume the child, i.e. the last report of the chain.

**Response (200 — queued):**

```json
{
  "success": true,
  "data": {
    "reportId": 124,
    "parentReportId": 123,
    "pendingAttempts": 2,
    "message": "Resume job queued for microservice",
    "queueDepth": 1
  }
}
```

**Response Fields:**
- `reportId` - ID of the child report
- `parentReportId` - ID of the report being resumed
- `pendingAttempts` - Number of theater/date pairs that will be retried
- `message` - Human-readable status message
- `queueDepth` - Number of jobs in queue after this job was added

**Response (400 — invalid ID):**
```json
{
  "success": false,
  "error": "Invalid report ID"
}
```

**Response (400 — no pending attempts):**
```json
{
  "success": false,
  "error": "No pending attempts to resume"
}
```

**Response (403 — missing permission):**
```json
{
  "success": false,
  "error": "Permission denied"
}
```

**Response (404 — report not found):**
```json
{
  "success": false,
  "error": "Report not found"
}
```

**Response (409 — already resumed):** the report already has a child, whatever the child's status, except a child closed as `lost` or `interrupted` (`error_type` in its `errors`) without any attempt: the report can then be resumed again. `details` gives its ID (the most recent one if the report was resumed several times before this rule existed).
```json
{
  "success": false,
  "error": "Report already resumed",
  "details": [{ "resumedByReportId": 124 }]
}
```

**Response (409 — still running):** the report's run has not finished. No `details`. For a `queued` report, the error is `Report is still queued`. If its scraper died, the pairs it recorded and did not finish can be resumed 5 minutes after its last sign of life. If it recorded no attempt, it has nothing to resume (400); if it was itself a resume, resume its parent instead.
```json
{
  "success": false,
  "error": "Report is still running"
}
```

**Response (503 — Redis unavailable):** Redis did not answer within one second. No child report is created and no job is queued; try again once Redis is back. This is checked before the report itself, so it takes precedence over the 400 "no pending attempts", the 404 and the 409. In production, `error` is the generic `Internal server error`, as for every 5xx.
```json
{
  "success": false,
  "error": "Job queue unavailable"
}
```

If Redis fails after that check, while the job is being queued, the request ends with a 500 and the child report is removed, so the parent can still be resumed. The child is kept if its run has already started.

**Examples:**

Log in first: see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`.

```bash
# Resume a scrape
curl -b cookies.txt -X POST http://localhost:3000/api/scraper/resume/123 \
  -H "X-CSRF-Token: $CSRF"

# Check new report status
curl http://localhost:3000/api/reports/124 \
  -b cookies.txt
```

---

## Scrape Schedules

Schedule recurring scrapes using cron expressions.

Each route requires its own `scraper:schedules:*` permission. The `operator` role has the four of them; a custom role needs them assigned. Without the permission, the answer is `403`:

```json
{
  "success": false,
  "error": "Permission denied"
}
```

### List All Schedules

```http
GET /api/scraper/schedules
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:schedules:list`

**Response (200 — success):**
```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "name": "Daily Morning Scrape",
      "description": "Scrape all theaters every morning at 6 AM",
      "cron_expression": "0 6 * * *",
      "enabled": true,
      "target_theaters": ["W7504", "C0072"],
      "created_by": 1,
      "created_at": "2026-03-15T10:30:00Z",
      "updated_at": "2026-03-15T10:30:00Z"
    }
  ]
}
```

---

### Get Schedule by ID

```http
GET /api/scraper/schedules/:id
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:schedules:list`

**Response (200 — success):**
```json
{
  "success": true,
  "data": {
    "id": 1,
    "name": "Daily Morning Scrape",
    "description": "Scrape all theaters every morning at 6 AM",
    "cron_expression": "0 6 * * *",
    "enabled": true,
    "target_theaters": ["W7504", "C0072"],
    "created_by": 1,
    "created_at": "2026-03-15T10:30:00Z",
    "updated_at": "2026-03-15T10:30:00Z"
  }
}
```

**Response (404 — not found):**
```json
{
  "success": false,
  "error": "Schedule not found"
}
```

---

### Create Schedule

```http
POST /api/scraper/schedules
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:schedules:create`

**Request Body:**
```json
{
  "name": "Daily Morning Scrape",
  "description": "Scrape all theaters every morning at 6 AM",
  "cron_expression": "0 6 * * *",
  "enabled": true,
  "target_theaters": ["W7504", "C0072"]
}
```

**Request Fields:**
- `name` (string, required) - Schedule name (must be unique)
- `description` (string, optional) - Human-readable description
- `cron_expression` (string, required) - Cron expression (e.g., `0 6 * * *` for 6 AM daily)
- `enabled` (boolean, optional, default: true) - Whether schedule is active
- `target_theaters` (array, optional) - List of theater IDs to scrape (empty = all theaters)

**Response (201 — created):**
```json
{
  "success": true,
  "data": {
    "id": 1,
    "name": "Daily Morning Scrape",
    "description": "Scrape all theaters every morning at 6 AM",
    "cron_expression": "0 6 * * *",
    "enabled": true,
    "target_theaters": ["W7504", "C0072"],
    "created_by": 1,
    "created_at": "2026-03-15T10:30:00Z",
    "updated_at": "2026-03-15T10:30:00Z"
  }
}
```

**Response (400 — validation error):**
```json
{
  "success": false,
  "error": "Schedule name is required"
}
```

The name must not be taken by another schedule, otherwise the answer is also a 400: `Schedule name already exists`.

---

### Update Schedule

```http
PUT /api/scraper/schedules/:id
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:schedules:update`

**Request Body (all fields optional):**
```json
{
  "name": "Updated Schedule Name",
  "description": "Updated description",
  "cron_expression": "0 12 * * *",
  "enabled": false,
  "target_theaters": ["W7504"]
}
```

**Response (200 — success):**
```json
{
  "success": true,
  "data": {
    "id": 1,
    "name": "Updated Schedule Name",
    "description": "Updated description",
    "cron_expression": "0 12 * * *",
    "enabled": false,
    "target_theaters": ["W7504"],
    "created_by": 1,
    "created_at": "2026-03-15T10:30:00Z",
    "updated_at": "2026-03-18T15:45:00Z"
  }
}
```

**Response (400 — name already taken):**
```json
{
  "success": false,
  "error": "Schedule name already exists"
}
```

---

### Delete Schedule

```http
DELETE /api/scraper/schedules/:id
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:schedules:delete`

**Response (204 — deleted):**
```
(no body)
```

**Response (404 — not found):**
```json
{
  "success": false,
  "error": "Schedule not found"
}
```

---

### Trigger Schedule Immediately

```http
POST /api/scraper/schedules/:id/trigger
```

**Authentication:** Required (Bearer token)  
**Permission:** `scraper:schedules:update`

**Description:** Immediately trigger a schedule, bypassing the cron timing. If the schedule targets several theaters, only the first one is scraped.

**Response (200 — started):**
```json
{
  "success": true,
  "data": {
    "reportId": 43,
    "scheduleId": 1,
    "scheduleName": "Daily Morning Scrape",
    "message": "Schedule job queued for immediate execution",
    "queueDepth": 2
  }
}
```

---

[← Back to API Reference](./README.md)
