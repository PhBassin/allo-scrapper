# Reports API

**Last updated:** December 28, 2026 | Status: Current ✅

**Authentication:** All endpoints require authentication (Bearer token)

## Reports

### Get Scrape Reports

```http
GET /api/reports
```

**Authentication:** Required (Bearer token)

**Query Parameters:**
- `page` (optional, integer): Page number (default: `1`)
- `pageSize` (optional, integer): Reports per page (default: `20`)
- `status` (optional): `queued`, `running`, `success`, `partial_success`, `failed`, `rate_limited`
- `triggerType` (optional): `manual` or `cron`

**Response:**
```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": 43,
        "started_at": "2024-02-15T11:00:00.000Z",
        "completed_at": "2024-02-15T11:01:10.000Z",
        "status": "success",
        "trigger_type": "manual",
        "total_theaters": 1,
        "successful_theaters": 1,
        "failed_theaters": 0,
        "total_movies_scraped": 5,
        "total_showtimes_scraped": 15,
        "errors": [],
        "progress_log": [],
        "parent_report_id": 42,
        "resumed_by_report_id": null
      },
      {
        "id": 42,
        "started_at": "2024-02-15T10:00:00.000Z",
        "completed_at": "2024-02-15T10:15:23.000Z",
        "status": "partial_success",
        "trigger_type": "cron",
        "total_theaters": 2,
        "successful_theaters": 1,
        "failed_theaters": 1,
        "total_movies_scraped": 45,
        "total_showtimes_scraped": 234,
        "errors": [
          { "theater_name": "UGC Montparnasse", "theater_id": "C0042", "date": "2024-02-16", "error": "HTTP 503" }
        ],
        "progress_log": [],
        "parent_report_id": null,
        "resumed_by_report_id": 43
      }
    ],
    "total": 2,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1
  }
}
```

**Status** (on every report returned by the endpoints of this page):
- `queued` - The job waits for a scraper
- `running` - The run is in progress. `heartbeat_at` is its last sign of life, refreshed at least every 30 seconds (`null` while `queued`, and on older reports)
- `success`, `partial_success`, `failed`, `rate_limited` - The run is over

Before they read, these endpoints close the reports that nothing will finish, with a `System` entry in `errors`:
- a `running` report without a sign of life for 5 minutes (its scraper died): `error_type` is `interrupted`, the status comes from its attempts, and `completed_at` is its last sign of life. The pairs it recorded and did not finish can be resumed. Without any attempt, it is `failed` and has nothing to resume; if it was itself a resume, its parent can be resumed again
- a `queued` report no scraper took for 1 hour: it is `failed`, and `error_type` is `lost`

If such a run turns out to be alive, its report goes back to `running` and the entry is removed, unless it has been resumed in the meantime.

**Resume links** (on every report returned by the endpoints of this page):
- `parent_report_id` - ID of the report this one resumes, `null` if it is not a resume
- `resumed_by_report_id` - ID of the report that resumed this one, `null` if none. A report is resumed at most once (see [Resume a Scrape](./scraper.md#resume-a-scrape)); for older reports resumed several times, the most recent one. A child closed as `lost` or `interrupted` without any attempt does not count

**Example:**
```bash
# Get auth token (the Origin must be in ALLOWED_ORIGINS)
TOKEN=$(curl -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<your-password>"}' | jq -r '.data.token')

# Get reports
curl "http://localhost:3000/api/reports?page=1&pageSize=10" \
  -H "Authorization: Bearer $TOKEN"
```

---

### Get Scrape Report

```http
GET /api/reports/:id
```

**Authentication:** Required (Bearer token)

**Parameters:**
- `id` (integer): Report ID

**Response:**
```json
{
  "success": true,
  "data": {
    "id": 42,
    "status": "partial_success",
    "trigger_type": "cron",
    "total_theaters": 2,
    "parent_report_id": null,
    "resumed_by_report_id": 43
  }
}
```

**Example:**
```bash
# Get auth token (the Origin must be in ALLOWED_ORIGINS)
TOKEN=$(curl -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<your-password>"}' | jq -r '.data.token')

# Get specific report
curl "http://localhost:3000/api/reports/42" \
  -H "Authorization: Bearer $TOKEN"
```

---

### Get Scrape Report Details

```http
GET /api/reports/:id/details
```

**Authentication:** Required (Bearer token)

**Parameters:**
- `id` (integer): Report ID

**Description:** Get detailed breakdown of all scrape attempts for this report, including per-theater, per-date status.

**Response:**
```json
{
  "success": true,
  "data": {
    "report": {
      "id": 123,
      "started_at": "2026-03-24T10:00:00.000Z",
      "completed_at": "2026-03-24T10:05:00.000Z",
      "status": "rate_limited",
      "trigger_type": "manual",
      "parent_report_id": null,
      "resumed_by_report_id": 124
    },
    "attempts": {
      "C0042": [
        {
          "id": 2,
          "report_id": 123,
          "theater_id": "C0042",
          "theater_name": "UGC Montparnasse",
          "date": "2026-03-25",
          "status": "success",
          "error_type": null,
          "error_message": null,
          "http_status_code": null,
          "movies_scraped": 5,
          "showtimes_scraped": 15,
          "movies_found": 5,
          "failed_movies": null,
          "attempted_at": "2026-03-24T10:00:15.000Z"
        },
        {
          "id": 3,
          "report_id": 123,
          "theater_id": "C0042",
          "theater_name": "UGC Montparnasse",
          "date": "2026-03-26",
          "status": "rate_limited",
          "error_type": "http_429",
          "error_message": "HTTP 429 Too Many Requests",
          "http_status_code": 429,
          "movies_scraped": 0,
          "showtimes_scraped": 0,
          "movies_found": null,
          "failed_movies": null,
          "attempted_at": "2026-03-24T10:00:17.000Z"
        }
      ],
      "C0089": [
        {
          "id": 1,
          "report_id": 123,
          "theater_id": "C0089",
          "theater_name": "Max Linder",
          "date": "2026-03-25",
          "status": "partial",
          "error_type": null,
          "error_message": null,
          "http_status_code": null,
          "movies_scraped": 12,
          "showtimes_scraped": 40,
          "movies_found": 13,
          "failed_movies": [
            { "movie_id": 12345, "title": "Playtime", "error": "Connection terminated unexpectedly" }
          ],
          "attempted_at": "2026-03-24T10:00:05.000Z"
        }
      ]
    },
    "summary": {
      "total_attempts": 3,
      "successful": 1,
      "partial": 1,
      "failed": 0,
      "rate_limited": 1,
      "not_attempted": 0,
      "pending": 0
    },
    "resumable_count": 2
  }
}
```

**Response Fields:**
- `report` - The report, as returned by `GET /api/reports/:id` (shortened here), with its resume links
- `attempts` - The report's scrape attempts, grouped by theater ID and sorted by date
  - `theater_name` - Theater name (`null` if the theater no longer exists)
  - `date` - Scrape date in YYYY-MM-DD format
  - `status` - Attempt status (`pending`, `success`, `partial`, `failed`, `rate_limited`, `not_attempted`). A run records all its dates as `not_attempted` before it starts; a theater's unpublished dates are removed once its page is loaded. `partial`: the date's page was fetched but at least one movie failed; `success`: every movie counted in `movies_found` was saved
  - `error_type`, `error_message`, `http_status_code` - Error details (`null` if none). `error_type` is `interrupted` when the run stopped before the end of the date
  - `movies_scraped`, `showtimes_scraped` - What the attempt collected
  - `movies_found` - Movies the parser kept from the date's page (`null` if the page was not fetched, or for attempts recorded before this field existed). A movie without a readable ID or without any showtime is left out: it is neither counted here nor listed in `failed_movies`
  - `failed_movies` - For a `partial` attempt, the movies that failed, as `{ movie_id, title, error }`; `null` otherwise
  - `attempted_at` - When the scrape of the date started (when the attempt was recorded, if it did not)
- `summary` - Number of attempts by status
  - `total_attempts` - Total number of theater/date pairs
  - `successful`, `partial`, `failed`, `rate_limited`, `not_attempted`, `pending` - Pairs in each status
- `resumable_count` - Pairs a resume would retry (`partial`, `failed`, `rate_limited` or `not_attempted`). The whole date of a `partial` pair is scraped again

**Response (404 — not found):**
```json
{
  "success": false,
  "error": "Report not found"
}
```

**Example:**
```bash
# Get auth token (the Origin must be in ALLOWED_ORIGINS)
TOKEN=$(curl -X POST http://localhost:3000/api/auth/login \
  -H "Origin: http://localhost:3000" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<your-password>"}' | jq -r '.data.token')

# Get detailed report breakdown
curl "http://localhost:3000/api/reports/123/details" \
  -H "Authorization: Bearer $TOKEN"
```

**Use Cases:**
- **Debug rate limits**: See exactly which theater/date hit the rate limit
- **Resume planning**: Identify which attempts need to be retried
- **Performance analysis**: Understand failure patterns across theaters/dates
- **Audit trail**: Track complete history of scrape attempts

---

[← Back to API Reference](./README.md)
