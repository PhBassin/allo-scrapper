#!/bin/bash
# Make sure the Docker images of a version are built: succeeds only once a run of
# docker-build-push.yml for this exact tag has succeeded. In this order, it takes
# a run that already succeeded, waits for one in progress, or starts a new one.
# Never starts one for a version that a newer tag has replaced. Safe to run again
# after a failure.
#
# Usage: ./wait-for-release-images.sh <tag>
# Needs: a checkout that has the tag, and GH_TOKEN with `actions: write`
# Optional: WAIT_MINUTES (default 60), POLL_SECONDS (default 20)

set -euo pipefail

TAG="${1:?Usage: $0 <tag>}"
WORKFLOW="docker-build-push.yml"
WAIT_MINUTES="${WAIT_MINUTES:-60}"
POLL_SECONDS="${POLL_SECONDS:-20}"
DEADLINE=$((SECONDS + WAIT_MINUTES * 60))

COMMIT=$(git rev-parse --verify "refs/tags/${TAG}^{commit}")
# Replaced by the link to the build itself as soon as there is one
LINK="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-PhBassin/allo-scrapper}/actions/workflows/${WORKFLOW}"

fail() {
  echo "::error::$1 ${TAG} is not released. Build: ${LINK}"
  {
    echo "### ❌ ${TAG} is not released"
    echo ""
    echo "$1 The \`stable\` git tag did not move and no GitHub release was published."
    echo ""
    echo "- [Docker build](${LINK})"
    echo "- What to do: \"When the images of a release fail\" in \`CONTRIBUTING.md\`"
  } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 1
}

# Every failed `gh` or `git fetch` ends up here: it is tried again until the time
# limit, so it can neither fail the release by itself nor pass for a success.
pause() {
  if [ "$SECONDS" -ge "$DEADLINE" ]; then
    fail "The Docker build did not finish within ${WAIT_MINUTES} minutes."
  fi
  sleep "$POLL_SECONDS"
}

list_runs() {
  gh run list --workflow "$WORKFLOW" --branch "$TAG" --commit "$COMMIT" \
    --event workflow_dispatch --limit 50 --json databaseId,status,conclusion
}

# The newest version tag that contains this version: itself, unless it was replaced
newest_tag() {
  git fetch --quiet origin --tags --force &&
    git tag --contains "$COMMIT" --list 'v[0-9]*' --sort=-version:refname
}

until RUNS=$(list_runs); do pause; done

RUN_ID=$(jq -r '
  (map(select(.conclusion == "success")) + map(select(.status != "completed")))
  | .[0].databaseId // empty' <<< "$RUNS")

if [ -z "$RUN_ID" ]; then
  # Run ids only go up: this tells the new run from the ones that failed before
  LAST_ID=$(jq 'map(.databaseId) | max // 0' <<< "$RUNS")
  STARTED=false

  while [ -z "$RUN_ID" ]; do
    # A build also moves the `stable` and `latest` image tags: building a version that
    # a newer one has replaced, published or not, could bring production back to it.
    # Checked before every start, and nothing is started when it cannot be checked.
    if [ "$STARTED" = false ] && NEWEST=$(newest_tag); then
      NEWEST="${NEWEST%%$'\n'*}"
      if [ "$NEWEST" != "$TAG" ]; then
        fail "The newer version ${NEWEST} exists, so the images of ${TAG} are not built."
      fi
      if gh workflow run "$WORKFLOW" --ref "$TAG"; then
        STARTED=true
        echo "Started the Docker build of ${TAG}"
      fi
    fi
    # Also after an error: the build may have started all the same
    pause
    if RUNS=$(list_runs); then
      RUN_ID=$(jq -r --argjson last "$LAST_ID" \
        'map(.databaseId | select(. > $last)) | max // empty' <<< "$RUNS")
    fi
  done
fi

LINK="${LINK%/workflows/*}/runs/${RUN_ID}"
echo "Docker build of ${TAG}: ${LINK}"

while true; do
  if RESULT=$(gh run view "$RUN_ID" --json status,conclusion \
    --jq 'if .status == "completed" then .conclusion else "" end') && [ -n "$RESULT" ]; then
    break
  fi
  pause
done

if [ "$RESULT" != "success" ]; then
  fail "The Docker build ended with \"${RESULT}\"."
fi

echo "The Docker images of ${TAG} are published"
