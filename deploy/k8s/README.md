# allo-scrapper — Kubernetes deployment

This directory is a Kustomize template that deploys allo-scrapper to a
Kubernetes cluster (k3s, k3d, kind, or a managed cluster). It is a transposition of
[`../../docker-compose.yaml`](../../docker-compose.yaml), derived from a
production single-node k3s deployment.

```
GitHub (tag v*)
  │
  ▼  docker-build-push.yml (existing CI)
ghcr.io/phbassin/allo-scrapper{,-scraper}:X.Y.Z
  │
  ▼  newTag in kustomization.yaml + kubectl apply -k deploy/k8s
namespace allo-scrapper
  ├─ ics-db            StatefulSet  postgres:15-alpine, 5 Gi volume
  ├─ ics-redis         Deployment   redis:7-alpine, 1 Gi volume
  ├─ ics-web           Deployment   API + SPA, runs the migrations
  ├─ ics-scraper       Deployment   RUN_MODE=consumer (jobs from Redis)
  ├─ ics-scraper-cron  Deployment   RUN_MODE=cron (schedules from the DB)
  └─ Ingress ics-web   <DOMAIN> → ics-web:3000 (cluster's ingress controller)
```

## Files

| File | Purpose |
| --- | --- |
| `kustomization.yaml` | Entry point (`kubectl apply -k deploy/k8s`): namespace, image tag (the `IMAGE_TAG` equivalent), ConfigMap/Secret generators, Ingress host. |
| `namespace.yaml` | The `allo-scrapper` namespace. |
| `allo-scrapper.yaml` | Every service of `docker-compose.yaml` (`ics-db`, `ics-redis`, `ics-web`, `ics-scraper`, `ics-scraper-cron`) plus an Ingress. |
| `app.env.example` | Non-secret settings → ConfigMap `allo-config`. Copy to `app.env`. |
| `secrets.env.example` | `POSTGRES_PASSWORD`, `JWT_SECRET` → Secret `allo-secrets`. Copy to `secrets.env`. |

`app.env` and `secrets.env` are git-ignored: never commit them.

## Architecture decisions

- **`docker-compose.yaml` stays the source of truth.** Same images, env vars
  and `RUN_MODE`/`SCRAPE_MODE` values. A release that changes a service in
  compose changes it here too (see the release checklist in
  [`CONTRIBUTING.md`](../../CONTRIBUTING.md#releases-and-versioning)).
- **Kustomize, not Helm.** Built into `kubectl` (`apply -k`): no extra tool,
  no templating language.
- **Pinned tag, no auto-update.** There is no Watchtower equivalent. A release
  is deployed by bumping `newTag` and re-applying.
- **No `storageClassName`, no `ingressClassName`.** The cluster defaults are
  used, so the template works unchanged on k3s, kind or a managed cluster.
- **No `init.sql`.** The `ics-web` migrations (`AUTO_MIGRATE=true`) create the
  whole schema on an empty database, as in compose.
- **Single replica everywhere.** Postgres and Redis use ReadWriteOnce volumes.
  Redis and the cron scraper use `strategy: Recreate`: two Redis pods never
  share the volume, and two cron schedulers never run at once during a
  rollout.

### Mapping from Docker Compose

| docker-compose | Kubernetes |
| --- | --- |
| `depends_on: ics-db, ics-redis (service_healthy)` | init containers `wait-db` (`pg_isready`) on `ics-web` and `ics-scraper`, and `wait-redis` (`redis-cli ping`) on `ics-web`, `ics-scraper` and `ics-scraper-cron` |
| (no equivalent) | init container `wait-schedules` on `ics-scraper-cron`: waits until the migrated `scrape_schedules` table exists. The cron scraper also retries loading its schedules by itself; this is a safety net. |
| `healthcheck` | `readinessProbe` (db, redis); `startupProbe`/`readinessProbe`/`livenessProbe` on `/api/health` (web) |
| `postgres-data` volume | `volumeClaimTemplates` (5 Gi), `PGDATA` in a subdirectory (volume roots often hold `lost+found`) |
| `restart: unless-stopped` | Deployment/StatefulSet (implicit) |
| `.env` (`deploy/.env.example`) | `app.env` + `secrets.env` → `configMapGenerator`/`secretGenerator` (hashed names: pods roll when a value changes) |
| `IMAGE_TAG` | `images[].newTag` in `kustomization.yaml` |
| Traefik labels (`deploy/docker-compose.prod.yml`) | `Ingress` (any controller; TLS secret or cert-manager annotation) |
| (none) | `/dev/shm` as a 256 Mi memory `emptyDir` for headless Chromium (the container default of 64 MiB is too small) |
| (none) | resource requests/limits for every container |

## Prerequisites

- A cluster with a **default StorageClass** (k3s/k3d: `local-path`) and an
  **ingress controller** (k3s/k3d: Traefik).
- `kubectl` 1.27+ (it embeds Kustomize), pointed at the cluster.
- A domain whose DNS points to the ingress controller.
- Images: a release that creates the schema from its migrations on an empty
  database (any release after 4.10.1). 4.10.1 and older still need
  `docker/init.sql` on a fresh database (see [Troubleshooting](#troubleshooting)).

## Bootstrap

Run from the repository root (or from a copy of `deploy/k8s/`).

### 1. Secrets

```bash
cp deploy/k8s/secrets.env.example deploy/k8s/secrets.env
chmod 600 deploy/k8s/secrets.env
openssl rand -hex 32   # → POSTGRES_PASSWORD
openssl rand -hex 64   # → JWT_SECRET
nano deploy/k8s/secrets.env
```

### 2. Settings

```bash
cp deploy/k8s/app.env.example deploy/k8s/app.env
nano deploy/k8s/app.env   # ALLOWED_ORIGINS, TRUST_PROXY: see below
```

Set the domain in the `patches` of `kustomization.yaml` (both `value:` lines),
and the TLS certificate (see [TLS](#tls)).

#### `ALLOWED_ORIGINS`

The browser origins allowed by CORS: `https://` + every Ingress host,
comma-separated (`https://allo-scrapper.example.fr,https://www.allo-scrapper.example.fr`).
Same meaning as in compose.

#### `TRUST_PROXY`

Which proxies the API believes when they send `X-Forwarded-For`. The client IP
keys every IP-based rate limit, login included. On Kubernetes, requests reach
`ics-web` from the ingress controller's pod, so set it to your cluster's **pod
CIDR** (k3s/k3d default: `10.42.0.0/16`; elsewhere, the cluster CIDR from
your distribution or provider docs, of which each node's `spec.podCIDR` is a
slice). Left unset, every client shares the ingress controller's IP in the rate
limits. See
[Reverse Proxies and Client IPs](../../docs/guides/deployment/networking.md#reverse-proxies-and-client-ips).

#### TLS

The Ingress serves `<DOMAIN>` with the certificate in the Secret `ics-web-tls`
of the namespace. Pick one:

- **cert-manager**: uncomment the `cert-manager.io/cluster-issuer` annotation
  of the Ingress in `allo-scrapper.yaml`; cert-manager creates `ics-web-tls`.
- **Your own certificate**:
  `kubectl -n allo-scrapper create secret tls ics-web-tls --cert=fullchain.pem --key=privkey.pem`
  (after step 3 has created the namespace, or create it first with
  `kubectl apply -f deploy/k8s/namespace.yaml`).
- **Default certificate of the controller** (e.g. a wildcard configured in
  Traefik): the Ingress falls back to it while `ics-web-tls` does not exist.

Keep `COOKIE_SECURE=true` as soon as the site is served over HTTPS.

### 3. First apply

On an empty database, check first that `newTag` in `kustomization.yaml` is a
release after 4.10.1 (see [Prerequisites](#prerequisites)).

```bash
kubectl kustomize deploy/k8s | less   # optional: review what will be applied
kubectl apply -k deploy/k8s
kubectl -n allo-scrapper wait --for=condition=Ready pod --all --timeout=10m
```

All pods start in parallel; the init containers hold `ics-web` and
`ics-scraper` until the database and Redis answer, and `ics-scraper-cron` until the
`ics-web` migrations have created `scrape_schedules`. The first start pulls
the images and runs every migration (a few minutes at most).

### 4. Verify

```bash
kubectl -n allo-scrapper get pods                     # all Running, READY 1/1
kubectl -n allo-scrapper logs deploy/ics-scraper-cron | grep "cron task"
# → "1 cron task(s) scheduled" (the default weekly schedule)
curl -fsS https://<DOMAIN>/api/health                 # {"status":"healthy",...}
```

On the first start, `ics-web` creates the `admin` user and logs its random
password once:

```bash
kubectl -n allo-scrapper logs deploy/ics-web | grep -A1 "Username: admin"
```

Log in and change it. Scrape schedules are managed in **Admin → Schedules**.

## Update to a new release

1. Read the release notes: new or changed env vars go into `app.env` /
   `secrets.env` first.
2. Take the release's `deploy/k8s/` (`git checkout vX.Y.Z -- deploy/k8s`, or
   download it from the tag): its `newTag` is the release, and it carries any
   manifest change that came with the compose changes. Keep your `app.env`,
   `secrets.env`, domain patch and TLS choice.
3. Review and apply:

```bash
kubectl diff -k deploy/k8s     # what will change
kubectl apply -k deploy/k8s
kubectl -n allo-scrapper rollout status deploy/ics-web
```

`ics-web` runs the new migrations when it starts. Only the workloads whose
spec changed are rolled; a changed `app.env` or `secrets.env` rolls every pod
that reads it (the generated names change).

### Update that brings migration 028

This applies once, when the update brings
`migrations/028_partial_scrape_attempts.sql` to a database that does not have
it yet.

The new scrapers write two columns that this migration adds, and they do not
wait for `ics-web` to apply it. A scrape that runs in between saves its movies
and showtimes, but its attempts cannot be updated: they stay `pending`, which
a Resume does not pick up, and the report can end `failed` with nothing to
resume. If that happens, start a new scrape once `ics-web` is healthy.

The same applies to `migrations/029_queued_reports_and_heartbeat.sql`, which
ships with it. Without it, a cron run cannot create its report, so it does not
scrape at all, and the heartbeats of the other runs fail.

So migrate before the new scrapers start. Do it when no report is « En cours »
in the admin: stopping a scraper cuts its run. In step 3, before
`kubectl apply -k`, stop both scrapers and update `ics-web` alone, with the
`newTag` of `kustomization.yaml` as `X.Y.Z`:

```bash
kubectl -n allo-scrapper scale --replicas=0 deploy/ics-scraper deploy/ics-scraper-cron
kubectl -n allo-scrapper set image deploy/ics-web web=ghcr.io/phbassin/allo-scrapper:X.Y.Z
kubectl -n allo-scrapper rollout status deploy/ics-web   # Ready = migrations applied
kubectl -n allo-scrapper exec ics-db-0 -- psql -U postgres -d ics -tAc "SELECT version FROM schema_migrations WHERE version ~ '^02[89]' ORDER BY version"
```

The last command must print `028_partial_scrape_attempts.sql` and
`029_queued_reports_and_heartbeat.sql`.

If `rollout status` fails, stop there and read the `ics-web` logs. Otherwise
run `kubectl apply -k deploy/k8s` as usual: it starts both scrapers again
(the manifests say `replicas: 1`). For the same reason, scaling them down is not
enough without updating `ics-web` first.

## Daily operations

```bash
alias k='kubectl -n allo-scrapper'

k get pods                                   # status
k logs -f deploy/ics-web                     # tail app logs
k logs -f deploy/ics-scraper-cron            # scheduler
k rollout restart deploy/ics-web             # restart one service
k exec -it ics-db-0 -- psql -U postgres ics  # SQL shell
k port-forward deploy/ics-scraper-cron 9091  # metrics: scraper_cron_active_tasks
```

## Rollback

Set `newTag` back to the previous release (or take the previous release's
`deploy/k8s/`) and re-apply:

```bash
kubectl apply -k deploy/k8s
```

For a quick revert of one workload without touching the files,
`kubectl -n allo-scrapper rollout undo deploy/ics-web` restores its previous
ReplicaSet; the next `apply -k` brings back whatever the files say.

Migrations are not rolled back: going back over a release that changed the
schema needs a database restore (see [Backups](#backups)).

## Backups

Not included. A `pg_dump` through the database pod works:

```bash
kubectl -n allo-scrapper exec ics-db-0 -- pg_dump -U postgres ics | gzip > ics-$(date +%F).sql.gz
```

A `CronJob` running `scripts/backup-db.sh` is a natural follow-up.

## Troubleshooting

**`ics-scraper-cron` stays in `Init:0/1`:**
- `wait-schedules` waits for the `scrape_schedules` table, created by the
  `ics-web` migrations: check `kubectl -n allo-scrapper logs deploy/ics-web`.

**`ics-web` restarts with `Migration failed: movies.source_url does not exist`:**
- The image predates the migration that creates the base schema (4.10.1 and
  older relied on `docker/init.sql`). Use a newer release on a fresh database.

**No scheduled scrape runs:**
- `kubectl -n allo-scrapper logs deploy/ics-scraper-cron | grep -E "cron task|schedule"`:
  expect `N cron task(s) scheduled` with N > 0. While the schedules cannot be
  read, the scraper logs `Failed to load schedules from database, retrying…`
  and keeps retrying; it also re-reads them every
  `SCHEDULE_RECONCILE_INTERVAL_SECONDS` (default 300).
- Check that a schedule is enabled in **Admin → Schedules**.

**HTTPS does not answer / wrong certificate:**
- `kubectl -n allo-scrapper describe ingress ics-web`: host, TLS secret, address.
- Check the DNS record and the ingress controller's logs.

**Login works, then every request returns 403 (CSRF):**
- `COOKIE_SECURE=true` over plain HTTP: serve the site over HTTPS (or set it
  to `false` for a local test only).

## What is NOT included here

- **Helm chart, HPA, multiple replicas.** Single replica by design.
- **Managed Postgres.** The template runs its own `ics-db`.
- **Monitoring stack** (`docker-compose.monitoring.yml`).
- **Backups** (see above).
- **Tunnels** (e.g. Cloudflare Tunnel): an extra Deployment pointing at
  `http://ics-web.<namespace>.svc.cluster.local:3000` works, but it is
  site-specific.
