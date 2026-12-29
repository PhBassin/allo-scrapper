# CONTEXT

Domain glossary for allo-scrapper. Devoid of implementation details — this is what things *mean*, not how they're stored.

## Core entities

### Theater

A cinema venue that screens movies. One Theater is one physical venue, identified by a stable external id.

A Theater has:
- a **name** (which may begin with a brand prefix such as "UGC" or "Pathé")
- an **address**, a city, a postal code
- an **image** and a **booking URL**
- exactly one **Source** it is scraped from (today, `'allocine'` for nearly all rows — see the Source concept below)

**Scraped-field ownership:** the name, address, postal code, city and image come from the Source on every scrape. For AlloCiné, the scraper reads the schema.org JSON-LD node whose `@type` is (or includes) `MovieTheater`, never another node such as an `Organization`. The name comes from `data-theater` first. The other fields fall back to `data-theater`, whose `location` only ever held `city` and `zip` (`scraper/src/scraper/theater-parser.ts`). Values are trimmed and HTML-decoded, so a whitespace-only value counts as empty. The upsert in `scraper/src/db/theater-queries.ts` follows two rules for each of these fields:
- an empty scraped value never erases a stored one;
- a non-empty scraped value always replaces the stored one, including a value an admin typed in. A manual edit only lasts until the Source provides a value.

A Theater without a URL is never scraped, so its manual values are never replaced. The city is stored as the Source gives it (for example `Paris 14e arrondissement`); it is not normalised.

The number of screens in a venue is **not a domain attribute** of a Theater here. It was historically collected and displayed, but has been removed — see ADR 0002.

**What a Theater is *not*:**
- A Theater is not a brand. "UGC" is a name prefix; "UGC Bercy" is one Theater. There is no `Brand` entity in this model.
- A Theater is not a data source. The source website is a property of a Theater, not the other way around.
- A Theater is not a count of screens. The number of physical screens in a venue is not a domain attribute here — see ADR 0002.

**Lifecycle:** A Theater is either *active* (row present, scraped on schedule) or it does not exist (row deleted, all history lost via `ON DELETE CASCADE`). There is no soft-delete / closed-state concept: closing a Theater means deleting the row, and all its historical Showtimes and WeeklyPrograms are removed with it. See ADR 0001 for the rationale.

### Showtime

One specific scheduled showing of a Movie at a Theater. A Showtime has a date, a start time, a combined `datetime_iso`, a format (e.g. IMAX, 3D), and a list of "experiences" (e.g. Dolby Atmos, 4DX).

**Identity:** a Showtime is identified by its theater, movie, date, start time, version and format. When the Source lists the same combination several times (two rooms, or VOST and VOST for the hard of hearing), it is one Showtime, with the union of their experiences (`mapShowtimes`, `scraper/src/scraper/theater-json-parser.ts`).

**"Showtimes" (plural) is not a separate concept.** It is the plural of Showtime — used for the table name, query results, and UI page names. The domain has one concept: a Showtime.

**What a Showtime is *not*:**
- Not a **Screening**. The codebase has no entity called Screening. The word appears in docs only as an adjective ("screening schedules"). The canonical term is **Showtime**.
- Not a **Session**. "Session" is reserved for user-auth (cookie sessions, SSE subscriber sessions) — see the *Session* entry under Authentication. Using "session" for a movie showing will collide.
- Not a **Séance**. The table was historically named `seances` (French) and was deliberately renamed to `showtimes` (English) — see `docs/project/white-label-plan.md:580, 596`. The team chose the English word. French comments still say "séance" but that's a comment-language choice, not a domain concept.

### WeeklyProgram

A week-level programming fact: "Movie X is programmed at Theater Y in week W." A WeeklyProgram has a `week_start` date, an `is_new_this_week` flag (true if the movie was newly added to that Theater's program that week), and a `scraped_at` timestamp (when this fact was last confirmed).

**WeeklyProgram is a first-class concept, not derived from Showtimes.** The two entities overlap on `(theater_id, movie_id, week_start)` but carry different facts:
- A Showtime answers *"at what times does this movie screen at this Theater?"*
- A WeeklyProgram answers *"is this movie programmed at this Theater this week, and is it new?"*

The `is_new_this_week` flag cannot be derived from current `showtimes` alone — it requires comparing against prior weeks. The `scraped_at` timestamp records when the programming fact was last confirmed, which is independent of when individual Showtimes were last scraped.

### Source

An external website that publishes showtime data and from which one or more Theaters are scraped. Examples today: `'allocine'`. A Source is an **identity** (a stable string), not a parser.

**Source and Theater:** every Theater has exactly one Source. Today, one Source is used to scrape many Theaters; the data model does not require a Source to be 1:1 with Theaters.

**What a Source is *not*:**
- Not a **Strategy**. A Strategy is the *code* that knows how to scrape a given Source — the parser/adapter. Source is the identity; Strategy is the implementation. The two are 1:1 in the current code, but they are distinct concepts (the strategy can change while the source name stays the same; the source name identifies *what* is being scraped, the strategy identifies *how*).
- Not a **Parser**. A Parser is a helper function inside a Strategy that handles a specific data shape (an HTML page, a JSON blob). Parsers are implementation detail of Strategies, not domain entities.

**Practical note:** "Add support for a new Source" = add a new Strategy whose `sourceName` matches a new Source string. The Source identity is what Theater rows reference; the Strategy is what the scraper wires up.

## Scraping

The terms in this section name the recurring concepts of one end-to-end scrape run. A run is initiated by a ScrapeJob on the Redis queue, executed by the scraper microservice which emits ProgressEvents during the run, and tracked in the database via a ScrapeReport (the run-level record) holding many ScrapeAttempts (one per `(theater, date)` pair). One concept — Resume — lets a stopped/incomplete run be re-issued scoped to only its unfinished attempts. RateLimitConfig governs the API-side request throttling that protects AlloCiné responses from being overwhelmed.

### ScrapeReport

The persisted, run-level record of one scrape run (`scrape_reports` row; types in `server/src/db/report-queries.ts` and `scraper/src/db/report-queries.ts`). The API creates it as `queued`, with the job it publishes; the scraper creates those of its own runs (cron and direct) as `running`. It holds the run counters (theaters, movies, showtimes, the `errors` list), the run's ScrapeAttempts and, for a Resume, a `parent_report_id`.

Its **status** is one of `queued | running | success | partial_success | failed | rate_limited` (`ReportStatus`). `started_at` is the creation time, waiting time included. When the run ends, `completeScrapeReport` (`scraper/src/scraper/report-status.ts`) derives it from the report's ScrapeAttempts — the attempts are the source of truth (ADR 0003) — with `deriveReportStatus` (`packages/scraper-protocol/src/report-status.ts`), in this priority:

1. `rate_limited` if any attempt is `rate_limited`;
2. `success` if every attempt is `success`;
3. `failed` if no attempt is `success` or `partial`;
4. `partial_success` otherwise.

A run that recorded no attempt keeps the counter rule: no failed theater → `success`, some successful theaters → `partial_success`, otherwise `failed`. A Resume is the exception: it only plans the parent's pending pairs, so a Resume that recorded no attempt scraped nothing and is `failed`, with a `System` entry in its `errors` explaining it (`RESUME_SCRAPED_NOTHING_ERROR`: each pending pair was outside the scrape window, not published by the Source, or for a theater no longer configured). A run that throws is `failed`, and its `pending` attempts become `failed` / `interrupted` (`failScrapeReport`, same file). A Schedule's `last_run_status` has no `rate_limited`: a rate-limited scheduled run is recorded there as `partial_success`.

**`queued → running`: the pickup.** When a scraper takes the job, `pickUpScrapeReport` (`scraper/src/db/report-queries.ts`) sets the report `running` with a first heartbeat.

**Heartbeat.** `heartbeat_at` is the last sign of life of a run. It is refreshed at each attempt transition and every 30 s for as long as the run lasts, `add_theater` runs included (`scraper/src/scraper/heartbeat.ts`). It is null while the report is `queued`, and on reports written before migration 029.

**Orphan sweep.** `sweepOrphanReports` (`packages/scraper-protocol/src/orphan-sweep.ts`, the only implementation) closes the reports nothing will finish. Each scraper container runs it at startup; the server runs it before it reads reports or the scraper status, and before it decides on a Resume. Ages use PostgreSQL's clock:

- **Orphan**: a `running` report without a sign of life for more than 5 minutes (counted from `started_at` if it has no heartbeat). Its scraper died. Its `pending` attempts become `failed` / `interrupted`, and its status is derived from its attempts; without any attempt, it is `failed`. Its `completed_at` is its last sign of life (`heartbeat_at`, else its latest `attempted_at`, else `started_at`), and its `errors` get a `System` entry with `error_type: 'interrupted'`. Its run counters stay empty.
- **Lost** job: a `queued` report no scraper took for more than 1 hour. It becomes `failed`, with a `System` entry with `error_type: 'lost'`. "Lost" is not a status: a lost report is a `failed` one with that entry and no attempt.

Neither is final if the run turns out to be alive:

- A lost job that shows up after all runs, and its report goes back to `running`. It is skipped if its pairs are scraped by another report: its parent has been resumed by another child since, or its parent is itself `running` again.
- A run swept by mistake (its database was unreachable) goes on. Its next heartbeat (`touchHeartbeat`, `scraper/src/db/report-queries.ts`) sets its report `running` again, and removes `completed_at` and the sweep's entry in `errors`; it does the same for a report still `queued` because the pickup could not be written. It leaves the report as is once its pairs were handed over: the report has been resumed, or its parent has been resumed by another child. Either way the run's own final write wins. A report closed by its own run is never opened again.

A report is **resumable** when it has at least one attempt in `partial | failed | rate_limited | not_attempted` (`RESUMABLE_ATTEMPT_STATUSES`, `server/src/db/scrape-attempt-queries.ts`). `GET /api/reports/:id/details` returns that number as `resumable_count`; see Resume.

**What a ScrapeReport is *not*:**
- Not a **ScrapeRun** (the transient in-process object that drives the run) nor a **ScrapeSummary** (the run's in-memory result). The ScrapeSummary feeds the report's counters; it no longer decides its status.
- Not a **ScrapeJob**. The job lives in Redis and disappears when a scraper takes it; a `queued` report is its trace in the database.

### ScrapeAttempt

One per-`(theater, date)` outcome inside a ScrapeReport. A ScrapeAttempt is the unit of "did we get data for this theater on this date for this run?". Lives at `server/src/db/scrape-attempt-queries.ts` and is also persisted under that name in the scraper's local DB copy.

A ScrapeAttempt has a **status** drawn from a small finite state machine. A Resume creates a NEW ScrapeAttempt on a fresh `report_id`; it does not re-open an old one. A run only writes attempts when it carries its report id (`options.reportId`); every run started by a ScrapeJob, the cron or a direct run does (an `add_theater` job does not).

**The plan.** Before its first date, a run inserts every pair it plans as `not_attempted`, in one statement (`ScrapeRun.prepare`, `createAttemptPlan`). A pair the run never reaches, because of a rate limit or because its scraper died, therefore stays `not_attempted` and can be resumed. The planned dates of a theater are the run's dates or, in a Resume, only those still pending for that theater in the parent report; a pending pair outside the scrape window, or whose theater is no longer configured, is not planned. The published dates of a theater are only known once its page is loaded: its unpublished dates then leave the plan (their rows are deleted). A theater the run did not reach keeps all its dates.

Transitions:

- `not_attempted → pending` — the date is about to be scraped; `attempted_at` is stamped again. If the row is missing (the plan could not be inserted), it is created as `pending`.
- `pending → success` — the date's page was fetched and **every movie found on it was processed** (a page without any movie included; see `movies_found` below for what counts as found); `movies_found`, `movies_scraped` and `showtimes_scraped` are stamped, `failed_movies` is null.
- `pending → partial` — the date's page was fetched but at least one movie failed, even if all of them did; the same counts are stamped, and `failed_movies` lists each failed movie as `{ movie_id, title, error }` (`FailedMovie`). The other movies are saved. A movie whose *detail page* alone cannot be loaded is not a failed movie: it is saved with its showtimes.
- `pending → failed` — a non-rate-limit error (parse, 5xx, network, timeout); `error_type`, `error_message`, `http_status_code` are stamped. Also, with `error_type` `interrupted`, when the run threw or was swept as an orphan before the date ended.
- `pending → rate_limited` — a `RateLimitError` (HTTP 429 from the source). The run stops there: the pairs after it stay `not_attempted`.
- `not_attempted → failed` — a theater's metadata (its page and available dates) cannot be loaded: each of its planned dates is stamped with the error (`ScrapeRun.runTheater`, `scraper/src/scraper/scrape-run.ts`).

`error_type` takes the values of `classifyError` (`scraper/src/utils/error-classifier.ts`): `http_429`, `http_5xx`, `http_4xx`, `network`, `parse`, `timeout`; and `interrupted`, written when the run stopped before the end of the date. (`lost` only appears in the `errors` of a ScrapeReport.)

`movies_found` counts the movies the parser kept, not everything the page lists: `parseShowtimeEntry` (`scraper/src/scraper/theater-json-parser.ts`) leaves out a movie without a readable id and a movie without any showtime. Such a movie is in neither `movies_found` nor `failed_movies`, and does not make the attempt `partial`; only the missing id is logged. `movies_found` and `failed_movies` are null on every other status, and on attempts recorded before migration 028.

Terminal states: `success`, `partial`, `failed`, `rate_limited`, and `not_attempted` once the run is over. There is no `pending → not_attempted`. The only way out of a terminal state is a run swept by mistake: when it ends its date, its result replaces `interrupted`.

**What a ScrapeAttempt is *not*:**
- Not the **run-level** record of a scrape. One ScrapeReport holds many ScrapeAttempts; see `getScrapeAttemptsByReport` in `server/src/db/scrape-attempt-queries.ts`, which also returns each attempt's `theater_name`.
- Not the **rate-limit configuration**. A `rate_limited` attempt is one *instance* of being throttled; see `RateLimitConfig` below for the configuration.
- Not the **dataset of what was scraped**. A `success` or `partial` attempt does not hold the movies and showtimes themselves — those are written straight to the main tables; the attempt holds only counts, timestamps and the list of failed movies.

### ScrapeSummary

The structured result of one scrape run, attached to the final `'completed'` (or `'failed'`) ProgressEvent. Carries run-level counters (theaters / movies / showtimes / dates / duration / per-error list) and a final `status`. **Canonical home is `packages/scraper-protocol/src/events.ts`** (issue #1212). The server-side copy at `server/src/services/progress-tracker.ts:19` and the scraper-side copy at `scraper/src/types/scraper.ts:113` are now re-exports from the protocol package; the duplicate declarations are gone.

### ScrapeRun

The scraper-internal runtime object that drives one end-to-end scrape run. A `ScrapeRun` owns the mutable run state — the `ScrapeSummary` it builds up, the `ScrapeConfig` read once at construction, and the optional progress publisher — and exposes the run as a deep module: coherent operations (`prepare`, `runTheater`, `runDate`, `loadAvailability`, `filterDates`, `finalize`) plus controlled mutators (`recordError`, `incrementSuccessfulTheater`, …). It lives at `scraper/src/scraper/scrape-run.ts`. The thin `runScraper` entry in `scraper/src/scraper/index.ts` constructs a `ScrapeRun` and drives it; it is not consumed outside the scraper microservice.

**What a ScrapeRun is *not*:**
- Not a **Session**. "Session" is reserved for user-auth (cookie sessions, SSE subscriber sessions) — see the *Session* entry under Authentication. A ScrapeRun is a single scrape execution, not a user/auth session.
- Not a **ScrapeReport**. A ScrapeReport is the persisted, server-side run-level record in the database. A ScrapeRun is the transient scraper-process object whose final `ScrapeSummary` feeds the `'completed'` ProgressEvent; it is not written to a row.
- Not a **ScrapeSummary**. The ScrapeSummary is the structured result (counts + status) attached to the final event. A ScrapeRun *produces* a ScrapeSummary; it is not itself the summary.

### Resume

Re-issuing a stopped or incomplete scrape scoped to only the (theater, date) pairs that did not reach `success`. The UI exposes it as the report-level « Reprendre (N dates) » action at the top of a report's page (`client/src/pages/ReportsPage/ReportResumeAction.tsx`), where N is the report's `resumable_count` (« 1 date » in the singular). It is shown whenever `resumable_count > 0` and the user holds `scraper:trigger`, whatever the report status, except while the report is still `queued` or `running`. Once the report has a child, a link to the child replaces it (see the chain rule). The orange notice of a `rate_limited` report only explains the 429. The action goes through the `resume` function of `useReportsData` (`client/src/hooks/useReportsData.ts`), which then opens the child report; the API path is `POST /api/scraper/resume/:reportId` (`server/src/routes/scraper.ts`, `ScraperService.triggerResume`); the scraper-runtime flag is `options.resumeMode: true` and the payload list is `options.pendingAttempts: Array<{ theater_id; date }>` (`scraper/src/scraper/index.ts:146-147`).

A Resume always produces a **new** ScrapeReport with `parent_report_id` set to the original. The server reads `getPendingScrapeAttempts(parentReportId)` (any attempt in `RESUMABLE_ATTEMPT_STATUSES`: `partial | failed | rate_limited | not_attempted`), translates them into the `pendingAttempts` payload, and publishes a new ScrapeJob in resume mode. The scraper then only visits the theaters that have pending pairs, and `ScrapeRun.filterDates` narrows each theater's plan to its pending dates; its plan holds only those pairs. The new report therefore holds nothing but the resumed pairs. The whole date of a `partial` pair is re-scraped, not only its failed movies; showtime ids are deterministic, so the showtimes already saved are updated, not duplicated. Past dates are not filtered out by the server; the scraper only scrapes the pending dates that are in its scrape window (`getScrapeDates`) and still published by the Source. `ScrapeRun.prepare` leaves out a theater with no pending date in the window: its page is not loaded, and it counts in neither the run totals nor the progress events. A Resume that ends up scraping no pair at all records no attempt and its report is `failed` (see ScrapeReport).

**Chain rule: a report is resumed at most once.** The report created by a Resume is the **child** of the report it resumes, its **parent**. Resumes therefore form a linear chain, and only its last link can be resumed; that Resume carries only that link's resumable attempts. The API exposes both ends on every report: `parent_report_id` and `resumed_by_report_id` (the child, computed from the children's `parent_report_id`, not a column). Reports resumed several times before this rule existed keep all their children, and `resumed_by_report_id` is the most recent one. `POST /api/scraper/resume/:reportId` answers **409**:

- when the report already has a child, whatever the child's status (except one that resumed nothing, see below), with `details: [{ resumedByReportId }]`. The client then opens that child, as after a successful Resume;
- when the report is still `queued` or `running`, without a child id.

A child that the orphan sweep closed without any attempt (a **lost** job, or a run that died at once; see ScrapeReport) resumed nothing, so it does not count: its parent can be resumed again, and `resumed_by_report_id` ignores it. The rule is one SQL condition, `resumedNothingSql` (`packages/scraper-protocol/src/orphan-sweep.ts`), also used by the pickup and the heartbeat. A Resume that ran to its end without anything to scrape does count. Known limit: if a Resume loses the database for more than 5 minutes before it writes its plan, and its parent is resumed again meanwhile, both children scrape the same pairs and the chain has two branches; the work is done twice, but no data is wrong.

`ScraperService.triggerResume` (`server/src/services/scraper-service.ts`) makes these checks, reads the pending attempts and creates the child in one transaction, under a `FOR UPDATE` lock on the parent row, so two concurrent requests give one child and one 409. The pickup of a job, and a heartbeat that opens a report again, lock the parent row then the report's own row too, so that neither can cross a Resume of either report. The job is published after the commit; if that fails, the child is deleted so the parent stays resumable, unless it already has an attempt or is no longer `queued` (Redis took the job and only its reply was lost). Before any of this, the server asks Redis to answer (`RedisClient.isAvailable`, one second at most) and refuses the Resume with a **503** if it does not, whatever the report's state: a job sent to a stopped Redis waits in the client's offline queue, and the child would block its parent meanwhile.

In the UI, the report page shows « Repris par le rapport #N → » and « Reprise du rapport #P » to everyone who can view the report, and the reports list tags a child « reprise de #P ».

**Resume is not free retry.** It does not re-scrape dates that already reached `success` in the parent report. It is also not idempotent on the receiving theater: a date that was `not_attempted` in the parent becomes a brand new `not_attempted → pending → success/failed/...` sequence under the new report id.

### ScrapeJob

A unit of work submitted by the server over the Redis `scrape:jobs` list for the scraper microservice to execute. A ScrapeJob is a **discriminated union**: `{ type: 'scrape' }` for a standard run and `{ type: 'add_theater' }` for fetching metadata for a new AlloCiné URL and scraping everything it publishes. Every job carries a `reportId` and an optional OpenTelemetry `traceContext`.

**Canonical home is `packages/scraper-protocol/src/jobs.ts`** (issue #1212). Both `server/src/services/redis-client.ts` and `scraper/src/redis/client.ts` re-export the type and the `serializeJob` / `parseJob` helpers from the protocol package; the previous duplicate declarations are gone. `parseJob` validates the discriminated union at the parse boundary — the safety net that catches any future drift.

The `ScrapeJobScrape.options` shape now has a single canonical declaration that includes `resumeMode` and `pendingAttempts` for the Resume case. Both sides of the wire agree, and the scraper's local `ScrapeOptions` (`scraper/src/scraper/index.ts:140`) is now a scraper-internal type that no longer needs to redeclare wire fields.

### ProgressEvent

A discrete event published by the scraper onto the Redis `scrape:progress` pub/sub channel during a run, fanned out by the server to connected SSE clients. The union covers run start (`started`), per-theater and per-date lifecycle (`theater_started`, `date_started`, `date_completed`, `date_failed`, `date_stale`), per-movie lifecycle (`movie_started`, `movie_completed`, `movie_failed`), run completion (`completed` with the ScrapeSummary), and fatal failure (`failed`).

**Canonical home is `packages/scraper-protocol/src/events.ts`** (issue #1212). The scraper's local declaration at `scraper/src/types/scraper.ts:98` and the server's re-declaration at `server/src/services/progress-tracker.ts:4` are now re-exports from the protocol package.

### ScheduleChangeEvent

A fire-and-forget pub/sub notification on the Redis `scraper:schedule:changed` channel telling the scraper to reload its local cron registrations after the admin has created, updated, or deleted a `scrape_schedules` row. The event carries `action: 'created' | 'updated' | 'deleted'`, `scheduleId`, and the optional denormalized `schedule` snapshot. The **server is the source of truth** for the schedules table; the scraper subscribes and re-evaluates its in-process cron jobs in response.

**Canonical home is `packages/scraper-protocol/src/events.ts`** (issue #1212). The previous scraper-side declaration at `scraper/src/redis/client.ts:9` and server-side declaration at `server/src/services/redis-client.ts:15` are now re-exports from the protocol package.

**ScheduleChangeEvent is not Schedule.** A `Schedule` is the persisted row in the `scrape_schedules` table (server-admin CRUD via `routes/scraper-schedules.ts`); a `ScheduleChangeEvent` is the live pub/sub notification that one of those rows changed. The event's optional `schedule` snapshot is a payload convenience, NOT a redefinition of the row — readers should fetch the row from the DB if they need canonical state.

### Schedule reconciliation

How the scraper's cron mode (`RUN_MODE=cron`) keeps its in-process cron tasks — one per enabled, valid Schedule — equal to the `scrape_schedules` table. It lives in `CronScheduler` (`scraper/src/cron/cron-scheduler.ts`), wired to the database, node-cron, Redis, the gauge and the process signals by `runCronMode()` (`scraper/src/cron/cron-mode.ts`), which `runCron()` in `scraper/src/index.ts` calls (issue #1381). Three paths change the tasks:

- **Initial load**: read the enabled Schedules at startup and plan them. A failed read (database starting, migrations not applied yet) is retried with a capped exponential backoff (1 s doubling to 60 s) until it succeeds; the cron mode never gives up or exits on it. Stopping the process ends the retries.
- **ScheduleChangeEvent**: applied at once (see above). A `created` or `updated` event replaces the task already planned for that id, never adds a second one.
- **Reconciliation**: every `SCHEDULE_RECONCILE_INTERVAL_SECONDS` (default 300), re-read the enabled Schedules and diff: plan the missing ones, stop the deleted or disabled ones, replan the ones whose expression (or name) changed, leave the others untouched. A failed read keeps the current tasks. Two passes never overlap, and a Schedule changed by an event while a read was in flight keeps the event's state (the snapshot is older).

**Active cron tasks** (`scraper_cron_active_tasks`, a Prometheus gauge in `scraper/src/utils/metrics.ts`, port 9091) is the number of planned tasks, updated after each of the three paths and on shutdown. It is 0 while the Schedules cannot be read, so an empty scheduler can be alerted on (on the cron scraper only: other run modes always report 0).

**What Schedule reconciliation is *not*:**
- Not a run of a Schedule. Reconciliation only plans cron tasks; a task firing runs a scrape (a ScrapeRun recorded in a ScrapeReport with trigger `cron`).
- Not configured by environment variables: `CRON_SCHEDULE` / `SCRAPE_CRON_SCHEDULE` were never read by the cron mode and are gone. Schedules are managed in Admin → Schedules.

### RateLimitConfig

The configured thresholds that govern the server's per-endpoint HTTP rate-limit middleware. Lives at `server/src/services/rate-limit-source.ts` as the **flat runtime shape** consumed by the limiter: per-endpoint `*_Max` caps and `*_WindowMs` windows for general, auth, register, protected, scraper, public, and health routes. Resolution order (DB row in `rate_limit_configs` → env vars (e.g. `RATE_LIMIT_GENERAL_MAX`) → built-in defaults) lives in one place. The source is initialized once at boot (`loadFromDb(db)`) and the middleware subscribes to invalidation events so its limiter delegates are rebuilt whenever a limit or window value changes — picked up either by the 60-second poller (`services/rate-limit-refresher.ts`) or by the admin write path. A rebuild empties the in-memory hit counters, so `loadFromDb` notifies only when the loaded values differ from the current config: re-reading an unchanged row (every poll) or a row whose only change is its audit metadata (`updated_at`, `updated_by`, `environment`) leaves the limiters untouched.

**Rate-limit key.** Every limiter counts requests per client IP (IPv6 addresses grouped by subnet), except the protected and scraper ones: `authenticatedKeyGenerator` (`server/src/middleware/rate-limit.ts`) keys them on `user:<id>` when the request carries a current access token — the `access_token` cookie or a Bearer header, checked by `resolveAccessToken` exactly as `requireAuth` does (see *Token version*) — so users behind one IP do not share a quota. A missing, invalid, expired or revoked token falls back to the IP, so it cannot spend its user's quota.

The **admin-facing shape** `RateLimitAuditInfo` (`server/src/services/rate-limit-source.ts`) wraps the flat config under a `config` key and tacks on audit-only metadata: `source` (`'database' | 'env' | 'default'` — the layer that produced the values), `updatedAt`, `updatedBy` (the admin who last edited), and `environment`. The `source` discriminator is **audit metadata** about provenance of the row — it is NOT a domain property of the limit set itself, and it never reaches the per-request hot path. Admin GET returns `RateLimitAuditInfo`; the middleware sees only the flat `RateLimitConfig`.

**What RateLimitConfig is *not*:**
- Not a per-request decision. The limiter decides per-request allow/deny; the config sets the thresholds.
- Not the **Login throttle**, which counts failed logins per account in Redis with its own environment variables; see that entry under Authentication.
- Not the source-side rate limiter that protects AlloCiné (`RateLimitError`). Those are separate concerns: `RateLimitConfig` protects this service's HTTP surface; `RateLimitError` reports when the upstream source has throttled us.
- Not the same across services. Only the server has an HTTP surface to rate-limit; the scraper has no equivalent shape.

## Authentication

### Session

A user-auth **Session** is the server-side credential-issuance lifecycle for one logged-in user: the short-lived access token (HS256 JWT), the rotating refresh token (an httpOnly cookie backed by the `refresh_tokens` table), the double-submit CSRF token cookie, and the permission resolution that feeds the access token's claims. One user holds many Sessions at once — one per device — and changing the password revokes all of them, as does an admin password reset on that user (`UserService.resetPassword` in `services/user-service.ts`). A role change keeps them (see *Token version*).

The concept is implemented as a single deep module: `server/src/services/session-service.ts` (`SessionService`). Route handlers under `routes/auth.ts` (`/login`, `/refresh`, `/logout`, `/change-password`, `/me`) are thin shims over it; the cookie, refresh-token, and CSRF surface never appears inline in a route. `SessionService` composes `AuthService` (the access-token minter + password-validation primitive) and the refresh-token repository. The refresh-token lifetime is declared in **exactly one place** — `parseRefreshTokenExpiry` in `repositories/refresh-token-repository.ts`, driven by `REFRESH_TOKEN_EXPIRY` — and both the persisted token expiry and the refresh cookie's `maxAge` read from it. The access-token lifetime follows the same rule: `getAccessTokenMaxAgeMs` in `utils/jwt-config.ts` (driven by `JWT_EXPIRES_IN`, default `15m`) feeds both the JWT `exp` (`AuthService.mintAccessToken`) and the `access_token` cookie `maxAge`.

**Rotated vs revoked.** A refresh token is *rotated* when `/refresh` replaces it: it gets `revoked_at` **and** `replaced_by_id` (its successor, migration 026). It is *revoked* when a deliberate action ends it — logout, password change or admin reset — which sets only `revoked_at`. Only rotated tokens take part in reuse detection; presenting a revoked one is a plain 401.

**Refresh-token reuse.** `validateRefreshToken` returns a `RefreshTokenCheck` (`valid` / `race` / `rejected`, in `repositories/refresh-token-repository.ts`). Presenting a rotated token more than `REUSE_GRACE_MS` (30 s) after its rotation — measured by PostgreSQL (`in_reuse_grace`), the clock that wrote `revoked_at` — is a replay: if its successor was itself rotated, two parties hold diverging copies of the Session — a theft signal, so every refresh token of the user is revoked and a security event is logged; if the successor was never used (a refresh response lost on the network, or a thief that has not refreshed yet), only that successor is revoked, so the replayed branch dies and the user's other Sessions live on. Inside the grace window it is the legitimate concurrent-refresh race (`race`); a rotation that loses the same race (`rotateRefreshToken` returns a `RefreshTokenRotation` of status `race`) is one too, whereas a token revoked on purpose between validation and rotation is `rejected`. A race yields a 401 with `code: "REFRESH_RACE"` that, unlike every other refresh 401, does **not** clear the cookie surface — the winner's response carries the fresh cookies — and, without Web Locks, the client waits (up to 3 s) for those cookies to land (a new `csrf_token`) before retrying; if they never do, the refresh counts as failed. Under the lock no other refresh of the browser can be in flight, so a race fails at once. **Logging out with a rotated token** (`revokeRefreshToken`) is handled as a replay whatever the grace window says: an honest browser always logs out with its latest token, so a stale one means the successor went elsewhere — typically a thief who won the race. On the client, `client/src/api/core.ts` also serializes refreshes across tabs with the Web Locks API (lock `auth-refresh`) so tabs sharing one cookie jar never present the same refresh token twice.

**Session lock.** Rotation and user-wide revocation never interleave: `rotateRefreshToken` holds the user row `FOR SHARE`, while `revokeAllUserTokens` and replay handling hold it `FOR NO KEY UPDATE` (a password update takes the same lock). A refresh racing a password change therefore either sees its token revoked or has its successor revoked with the rest; one racing the user's deletion finds no user row under the lock and is rejected. `revokeAllUserTokens` only accepts a transaction client, since through the pool its lock would end with its own statement.

**Token version.** `users.token_version` (migration 027) is the user's credential version, copied into every access token as the `ver` claim by `AuthService.mintAccessToken`. `resolveAccessToken` (`utils/access-token.ts`) reads it when a request carries a correctly signed, unexpired access token (one primary-key lookup, made once per request) and discards the token when `ver` differs or the user no longer exists. The read only happens on routes behind one of its two consumers, `requireAuth` or the protected and scraper rate limiters; any other route never triggers it. The two consumers share that read: `requireAuth` (`middleware/auth.ts`) answers 401, and the per-user rate-limit key (`authenticatedKeyGenerator` in `middleware/rate-limit.ts`, see *RateLimitConfig*) falls back to the client IP — also on `/api/scraper/progress`, which has the scraper limiter but no `requireAuth`. Credential and permission changes therefore take effect at once instead of when the access token expires. It is bumped by `updateUserPassword` (self-service change and admin reset, which also revoke the refresh tokens in the same transaction: re-login required), by `updateUserRole` (sessions kept: the client refreshes silently into the new role, since `/refresh` re-reads it), and for every holder of a role by `setRolePermissions` (only when the permission set actually changes) and by an actual rename in `updateRole` (`db/role-queries.ts`). Re-assigning a user's current role is a no-op. `/refresh` reads the user only after rotating the refresh token, so a bump that committed while the rotation waited on the session lock is in the new token; a bump landing after it still makes the client's retry fail, so `client/src/api/core.ts` refreshes once more (at most two refreshes per request) before reporting the session expired. A `JWT_EXPIRES_IN` above `1h` logs a startup warning: a stolen access token stays usable that long unless the version is bumped.

**Wrong password.** A 401 normally means "no valid Session". The exception carries `code: "INVALID_CREDENTIALS"` (`InvalidCredentialsError` in `server/src/utils/errors.ts`): a login with a wrong username or password, or a password change with a wrong current password. It says nothing about the Session, so `client/src/api/core.ts` treats it as an ordinary error: no refresh, no `auth:unauthorized`, and the page shows the server's message. A password change sent with an expired access token first gets a 401 without that code, so it is still refreshed and retried.

**Session check.** On reload the client does not trust the user it kept in `localStorage`: `AuthProvider` (`client/src/contexts/AuthProvider.tsx`) validates it once through `GET /api/auth/me`. The call goes through `fetchClient` (`client/src/api/core.ts`) with `silentUnauthorized`: an expired access token is refreshed silently, like for any other API call, but a failure does not dispatch `auth:unauthorized`, so reloading a public page with a dead session does not redirect to `/login`. Only a definitive 401 — the server refused the refresh with a 401 (a lost `REFRESH_RACE` included), or the retries still get a 401 — drops the user (logged out). Any other failure of `/auth/me` or of the refresh (network error, request cut by another reload, 429, 5xx, unexpected refresh body, no answer within 10 s — `SESSION_CHECK_TIMEOUT_MS`, refresh included) says nothing about the Session, so the check ends and the user is kept: the server stays the authority on every later API call. The distinction only exists with `silentUnauthorized`: for any other request, a refresh without a usable answer still counts as an expired session. Whenever the user is kept, on success or not, it is read again from `localStorage`, where a refresh stores the full, up-to-date user (the `/me` body only carries `id` and `username`). Reaching the limit does not abort a refresh in flight, which is shared with other requests and rotates the token. While the check is pending, `isSessionLoading` (`client/src/contexts/AuthContext.ts`) is `true` and `isAuthenticated` is `false` — an *unknown* auth state, not a logged-out one. `AppRoutes` (`client/src/App.tsx`) renders `LoadingScreen` instead of `Layout` and the routes, so no guard or header decides on that unknown state; `ProtectedRoute` and `RequirePermission` (`client/src/components/`) also render nothing while it is `true`, so they stay correct when rendered outside `App`. With no stored user there is nothing to check and `isSessionLoading` is `false` from the first render.

**What a Session is *not*:**
- Not the **access token** itself. The access token is one credential *inside* a Session; `AuthService.mintAccessToken` is the canonical minter, and `SessionService` is its sole caller in the request cycle. Its claim set is `AccessTokenPayload` (`utils/access-token.ts`): the minter builds one, `resolveAccessToken` returns one, and `req.user` (`AuthRequest` in `middleware/auth.ts`) is typed as that payload without `ver`.
- Not an **SSE subscriber session**. The word "session" is reused loosely for a live SSE subscriber connection (see `attachProgressStream` in `services/sse-bridge.ts`); that is a transport-lifetime concept, unrelated to user-auth Sessions. The two share only the word.
- Not a **ScrapeRun** (one scrape execution) or a **Showtime** (a movie showing) — see those entries.

### Auth CORS rule

The **Auth CORS rule** decides which requests may reach the auth routes (`/api/auth/*`, the routes of a *Session*). It is stricter than the lenient CORS of the other API routes (`getCorsOptions` in `server/src/utils/cors-config.ts`), and is implemented by `getAuthCorsDelegate` in the same file, mounted in `server/src/app.ts`. It reads the whole request, not only its `Origin`:

- an `Origin` listed in `ALLOWED_ORIGINS` passes;
- `Origin: null` (a sandboxed iframe, issue #1096), an empty or an unknown `Origin` is rejected;
- with no `Origin`, `Sec-Fetch-Site` decides: `same-origin` passes (browsers send no `Origin` on the app's own same-origin `GET /api/auth/me`, issue #1384), any other value is rejected;
- with neither header (a non-browser client, a browser too old to send `Sec-Fetch-Site`, or any browser on a plain-HTTP origin other than localhost, such as a LAN address), only `GET` and `HEAD` pass.

A rejection is a `CorsRejectedError`: a 403 with a static body (`CORS_REJECTED_MESSAGE`) that never names the origin or `ALLOWED_ORIGINS`; what the rule looked at goes to a warning log only.

**What the Auth CORS rule is *not*:**
- Not the CSRF check: the double-submit token check (`csrfTokensEqual`, `server/src/app.ts`) runs before it, on every unsafe `/api` request except login, refresh and logout. The rule only filters by origin.
- Not an authentication check: a request it lets through still needs a valid *Session* where the route asks for one.

### Login throttle

The **Login throttle** limits failed logins **per account** (issue #1335): `reserveLoginAttempt(username, ip)` in `server/src/services/login-throttle.ts`, called by `AuthService.login`. It keeps two counters in Redis (keys `login-throttle:*`, all with an expiry):

- **account + IP**: after `LOGIN_THROTTLE_IP_MAX` failures (default 5), a delay of 1 minute that doubles with each new failure up to 15 minutes. A success clears it; otherwise it is forgotten one hour after the last failure.
- **account alone**: `LOGIN_THROTTLE_ACCOUNT_MAX` failures (default 50) in a fixed one-hour window that starts at the first one. A success does not clear it.

The account is the username of the request, trimmed and lowercased, then hashed; it may not exist, so the answer never reveals it. Usernames are case-sensitive, so two accounts that differ only by case share their counters. The IP is grouped as in the HTTP limiters (see the *Rate-limit key* of *RateLimitConfig*).

**Reservation.** An attempt is counted *before* its password is checked, and taken back on success (`LoginAttempt.succeeded`): counting after the failure would let parallel guesses through. Each step is one Lua script, run by `RedisClient.runScript`. A refused attempt is not counted; it throws a `TooManyRequestsError` (`server/src/utils/errors.ts`), which the error handler turns into a 429 with `Retry-After`. If Redis is not ready, or silent for one second, the login goes on without the throttle and a warning is logged.

**What the Login throttle is *not*:**
- Not the `authLimiter` of *RateLimitConfig*: that one counts the failed requests of an IP to login, refresh and change-password together, whatever the account, in memory, and runs before the throttle.
- Not an account lock: nothing is stored on the user, and the block ends by itself.
- Not applied to the current-password check of `AuthService.changePassword`, which needs a *Session*.

### Password policy

The **Password policy** is the set of rules a password must meet *when it is set*: `validatePasswordStrength(password, username?)` in `server/src/utils/security.ts` (issue #1333). It follows NIST SP 800-63B — no composition rules (uppercase, digit, special character), instead:

- **Length** of 12 to 128 characters (`PASSWORD_MIN_LENGTH` / `PASSWORD_MAX_LENGTH`), counted in Unicode code points. Surrounding spaces do not count toward the minimum (a run of spaces is not a password); the maximum counts the raw value. The maximum only bounds what can be set; verification has its own, wider bound (see "verifiable length bound" below).
- **Common-password blocklist**: `server/src/utils/common-passwords.txt` (SecLists, MIT; header documents sources and normalisation; regenerated by `server/scripts/generate-common-passwords.mjs`), read once into a `Set` when the module loads, resolved through `import.meta.url` and copied into `dist/utils/` by the server `build` script. `isCommonPassword` compares case-insensitively, ignoring surrounding spaces.
- **Not the username**: same case-insensitive, trimmed comparison; skipped when no username is given.

Its entry points are exactly the places a password is set: `UserService.createUser`, `UserService.resetPassword` and `AuthService.changePassword` (there is no self-registration endpoint). The client mirrors the length and username rules (`PASSWORD_MIN_LENGTH` / `PASSWORD_MAX_LENGTH`, `isSameAsUsername` in `client/src/utils/userValidators.ts`, shown live by `components/PasswordRequirements.tsx`) on every form that sets a password: `CreateUserModal` uses the username being created, `ChangePasswordPage` the signed-in user's from `AuthContext`; the blocklist stays server-side and the forms display the server's message.

**What the Password policy is *not*:**
- Not applied at login: `AuthService.login` only compares against the stored hash, so passwords set under older rules keep working until they are changed.
- Not the **verifiable length bound**: `comparePassword` (`server/src/utils/password.ts`) refuses any input longer than `MAX_VERIFIABLE_PASSWORD_LENGTH` (4096 UTF-16 units) before scrypt, so login and the current-password check cannot feed scrypt arbitrarily long strings. The refusal is a plain mismatch (generic 401, no oracle). The bound is far above 128 because passwords set before the policy had no maximum; only an account whose old password exceeds it would need an admin reset.
- Not the random-password generators (`generateRandomPassword` in `server/src/db/user-queries.ts` for the first-boot admin, and in `client/src/utils/password.ts` for admin resets): they produce 16-character passwords that satisfy the policy, and are not part of it.
