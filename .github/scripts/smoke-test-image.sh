#!/usr/bin/env bash
# Start a Docker image of this repository and check that it comes up.
#
#   bash .github/scripts/smoke-test-image.sh <web|scraper> <image>
#
# Starts a throwaway PostgreSQL and Redis (same versions as docker-compose.yaml)
# on their own network, then the image, with the settings of docker-compose.yaml:
#   web      its health check becomes healthy, /api/health reports the database
#            connected, and the last migration of migrations/ is applied.
#   scraper  the two deployed modes, consumer and cron, serve /metrics and are
#            still running a few seconds later. The database stays empty: the
#            errors logged about missing tables are expected.
#
# On failure, prints the state and the logs of the container and exits 1. The
# containers and the network are removed whatever the outcome; they all carry the
# label "allo-scrapper.smoke-test". No port is published on the host and every
# secret is generated for the run.
#
# <image> must exist locally: build or pull it first. SMOKE_TEST_TIMEOUT (default
# 120) is the time, in seconds, each container has to come up.
# Needs bash and docker. Used as is by the workflow docker-build-push.yml.
set -euo pipefail

POSTGRES_IMAGE="postgres:15-alpine"
REDIS_IMAGE="redis:7-alpine"
# How long a scraper must keep running once it has served /metrics.
SETTLE_SECONDS=5

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

log() { printf '[smoke-test] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

random_hex() { od -An -v -tx1 -N "$1" /dev/urandom | tr -d ' \n'; }

usage="usage: smoke-test-image.sh <web|scraper> <image>"
[[ $# -eq 2 ]] || die "$usage"
kind="$1"
image="$2"
[[ "$kind" == web || "$kind" == scraper ]] || die "$usage"
timeout="${SMOKE_TEST_TIMEOUT:-120}"
[[ "$timeout" =~ ^[1-9][0-9]*$ ]] || die "SMOKE_TEST_TIMEOUT must be a number of seconds"

docker image inspect "$image" >/dev/null || die "image $image not found locally: build or pull it first"

run_id="$(random_hex 6)"
label="allo-scrapper.smoke-test=$run_id"
prefix="allo-scrapper-smoke-$run_id"
postgres_password="$(random_hex 24)"

# ----------------------------------------------------------------- cleanup
# Runs a docker command in its own process group, out of reach of a Ctrl-C: an
# interrupted "docker run" could create its container after the cleanup.
# cleanup() waits for the command in flight.
uninterrupted() {
  set -m
  "$@" &
  set +m
  wait "$!"
}

remove_all() {
  local containers networks
  containers="$(docker ps -aq --filter "label=$label")" || return 1
  # -v: also the anonymous volumes. The ids are split on purpose.
  # shellcheck disable=SC2086
  [[ -z "$containers" ]] || docker rm -f -v $containers >/dev/null || return 1
  networks="$(docker network ls -q --filter "label=$label")" || return 1
  # shellcheck disable=SC2086
  [[ -z "$networks" ]] || docker network rm $networks >/dev/null || return 1
}

cleanup() {
  local status=$?
  trap '' HUP INT TERM PIPE
  set +e
  wait
  if ! uninterrupted remove_all; then
    log "ERROR: cleanup failed, look for the label $label"
    [[ "$status" -ne 0 ]] || status=1
  fi
  exit "$status"
}
trap cleanup EXIT

# -------------------------------------------------------------- containers
# start <name> <docker run arguments...>
start() {
  local name="$prefix-$1"
  shift
  uninterrupted docker run -d --pull=never --name "$name" --label "$label" \
    --network "$prefix" "$@" >/dev/null || fail "$name" "the container did not start"
}

is_running() { [[ "$(docker inspect -f '{{.State.Running}}' "$1")" == true ]]; }

# fail <container> <message>: prints what the container has to say, then exits.
fail() {
  log "---- state of $1"
  docker inspect -f 'status={{.State.Status}} exit_code={{.State.ExitCode}} oom_killed={{.State.OOMKilled}} error={{.State.Error}}{{with .State.Health}}
health={{.Status}}{{range .Log}}
  exit_code={{.ExitCode}} {{.Output}}{{end}}{{end}}' "$1" >&2 || true
  log "---- logs of $1 (last 200 lines)"
  docker logs --tail 200 "$1" >&2 2>&1 || true
  log "----"
  die "$2"
}

# wait_for <container> <what> <command...>: retries the command until it
# succeeds; fails at once if the container has stopped, or after $timeout.
wait_for() {
  local name="$1" what="$2"
  shift 2
  local started=$SECONDS
  until "$@" >/dev/null 2>&1; do
    is_running "$name" || fail "$name" "$name stopped before: $what"
    ((SECONDS - started < timeout)) || fail "$name" "$name: not after ${timeout}s: $what"
    sleep 1
  done
  log "$name: $what ($((SECONDS - started))s)"
}

# ------------------------------------------------------------------ checks
is_healthy() { [[ "$(docker inspect -f '{{with .State.Health}}{{.Status}}{{end}}' "$1")" == healthy ]]; }

api_reports_database() {
  docker exec "$1" node -e '
    fetch("http://localhost:3000/api/health", { signal: AbortSignal.timeout(5000) })
      .then(async (res) => {
        const body = await res.json();
        process.exit(res.ok && body.status === "healthy" && body.database === "connected" ? 0 : 1);
      })
      .catch(() => process.exit(1));'
}

migration_applied() {
  [[ "$(docker exec "$db" psql -U postgres -d ics -tAc \
    "SELECT count(*) FROM schema_migrations WHERE version = '$1'")" == 1 ]]
}

check_web() {
  local web="$prefix-web" migrations last_migration
  migrations=("$repo_root"/migrations/*.sql)
  last_migration="$(basename "${migrations[${#migrations[@]} - 1]}")"

  # Only the interval of the image's own health check changes (30s).
  start web "${common_env[@]}" --health-interval 2s \
    -e PORT=3000 \
    -e COOKIE_SECURE=true \
    -e ALLOWED_ORIGINS=http://localhost:3000 \
    -e TRUST_PROXY= \
    -e JWT_SECRET="$(random_hex 48)" \
    -e JWT_EXPIRES_IN=15m \
    -e AUTO_MIGRATE=true \
    "$image"
  wait_for "$web" "health check healthy" is_healthy "$web"
  wait_for "$web" "/api/health healthy, database connected" api_reports_database "$web"
  migration_applied "$last_migration" || fail "$web" "migration $last_migration is not applied"
  log "$web: migration $last_migration applied"
}

serves_metrics() {
  docker exec "$1" node -e '
    fetch("http://localhost:9091/metrics", { signal: AbortSignal.timeout(5000) })
      .then((res) => process.exit(res.ok ? 0 : 1))
      .catch(() => process.exit(1));'
}

check_scraper() {
  local mode scraper second
  for mode in consumer cron; do
    scraper="$prefix-$mode"
    start "$mode" "${common_env[@]}" -e RUN_MODE="$mode" "$image"
    wait_for "$scraper" "serves /metrics" serves_metrics "$scraper"
    # /metrics is up before the mode itself starts. There is no restart policy:
    # a container that is still running has not restarted.
    for ((second = 0; second < SETTLE_SECONDS; second++)); do
      sleep 1
      is_running "$scraper" || fail "$scraper" "$scraper stopped within ${SETTLE_SECONDS}s of serving /metrics"
    done
    serves_metrics "$scraper" || fail "$scraper" "$scraper no longer serves /metrics after ${SETTLE_SECONDS}s"
    log "$scraper: still running after ${SETTLE_SECONDS}s"
  done
}

# --------------------------------------------------------------------- run
for dependency in "$POSTGRES_IMAGE" "$REDIS_IMAGE"; do
  docker image inspect "$dependency" >/dev/null 2>&1 || docker pull --quiet "$dependency" >&2
done

log "testing the $kind image $image (run $run_id)"
uninterrupted docker network create --label "$label" "$prefix" >/dev/null

# tmpfs: faster, and no anonymous volume.
db="$prefix-db"
start db --network-alias ics-db --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD="$postgres_password" -e POSTGRES_DB=ics \
  "$POSTGRES_IMAGE"
start redis --network-alias ics-redis --tmpfs /data "$REDIS_IMAGE"
# Over TCP: during its first start PostgreSQL only listens on its socket.
wait_for "$db" "accepts connections" docker exec "$db" pg_isready -h localhost -U postgres -d ics
wait_for "$prefix-redis" "accepts connections" docker exec "$prefix-redis" redis-cli ping

common_env=(
  -e NODE_ENV=production
  -e POSTGRES_HOST=ics-db
  -e POSTGRES_PORT=5432
  -e POSTGRES_DB=ics
  -e POSTGRES_USER=postgres
  -e POSTGRES_PASSWORD="$postgres_password"
  -e REDIS_URL=redis://ics-redis:6379
  -e LOG_LEVEL=info
  -e TZ=Europe/Paris
)

"check_$kind"
log "OK: the $kind image $image starts"
