#!/bin/bash
# The Docker stack of the Playwright suite (see "E2E tests" in CONTRIBUTING.md)
#
#   scripts/e2e-stack.sh up              build it from the working tree, start it empty, seed it
#   scripts/e2e-stack.sh down            remove its containers, volumes, images and secrets
#   scripts/e2e-stack.sh logs [args...]  docker compose logs
#
# E2E_PORT: port of the app on 127.0.0.1 (default 3000)

# -E: the ERR trap of `up` also covers the functions it calls
set -Eeuo pipefail
cd "$(dirname "$0")/.."

# Ignored by git and by the Docker builds
ENV_FILE=.env.e2e.local
E2E_PORT=${E2E_PORT:-3000}
export E2E_PORT

# One project per checkout, or `up` and `down` in a git worktree would remove the
# stack of another one. Its containers, volumes, networks and images take this name.
PROJECT=allo-scrapper-e2e-$(pwd -P | cksum | cut -d' ' -f1)

compose() {
  # The name is explicit: COMPOSE_PROJECT_NAME would otherwise win over the files,
  # and `down` would remove the volumes of another stack.
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f docker-compose.yaml -f docker-compose.e2e.yml "$@"
}

random_hex() {
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
}

# Compose needs the secrets for every command, `down` and `logs` included
load_secrets() {
  if [ ! -f "$ENV_FILE" ]; then
    (umask 077 && printf 'POSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' "$(random_hex)" "$(random_hex)" > "$ENV_FILE")
  fi
  # Exported, they win over the same variables of the calling shell
  set -a
  # shellcheck source=/dev/null
  . "./$ENV_FILE"
  set +a
}

down() {
  compose down --volumes --remove-orphans "$@"
}

up() {
  trap 'echo "The e2e stack is not ready. Logs: npm run e2e:stack:logs. Remove it: npm run e2e:stack:down" >&2' ERR

  compose build
  # Always from an empty database, so that every `up` gives the same state
  down
  compose up --detach --wait

  # A DATABASE_URL of the calling shell would win over the POSTGRES_* variables
  env -u DATABASE_URL \
    POSTGRES_HOST=127.0.0.1 \
    POSTGRES_PORT="$(compose port ics-db 5432 | cut -d: -f2)" \
    POSTGRES_USER=postgres \
    POSTGRES_DB=ics_e2e \
    npm run --silent e2e:seed --workspace=allo-scrapper-server

  # The server keeps the rate limits in memory: restart it on the seeded ones
  compose restart ics-web
  compose up --detach --wait ics-web

  echo "E2E stack ready on http://localhost:$E2E_PORT (admin / admin)"
}

if ! [[ "$E2E_PORT" =~ ^[0-9]+$ ]]; then
  echo "E2E_PORT must be a port number, not \"$E2E_PORT\"" >&2
  exit 1
fi

case "${1:-}" in
  up)
    load_secrets
    up
    ;;
  down)
    load_secrets
    # The build cache stays: the next `up` is still fast
    down --rmi local
    rm -f "$ENV_FILE"
    ;;
  logs)
    load_secrets
    compose logs "${@:2}"
    ;;
  *)
    echo "Usage: $0 up|down|logs" >&2
    exit 1
    ;;
esac
