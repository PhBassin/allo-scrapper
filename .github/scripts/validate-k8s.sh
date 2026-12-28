#!/usr/bin/env bash
# Render the Kubernetes template (deploy/k8s) and validate it.
#
#   bash .github/scripts/validate-k8s.sh
#
# 1. Copies the template to a temporary directory and creates app.env and
#    secrets.env there from the .example files: the real deploy/k8s/app.env and
#    deploy/k8s/secrets.env (git-ignored) are neither read nor modified.
# 2. Renders it with kustomize (the engine of `kubectl kustomize`).
# 3. Validates the rendered manifests with `kubeconform -strict` against the
#    Kubernetes schemas of KUBERNETES_VERSION. When the only problem is that
#    schemas could not be downloaded, it waits and tries again (4 attempts,
#    about two minutes at most).
#
# Tools are downloaded once, at pinned versions with pinned SHA-256 checksums,
# into a cache directory (K8S_TOOLS_DIR, default ~/.cache/allo-scrapper/k8s-tools).
# Needs bash, curl, tar, sha256sum (or shasum) and network access (downloads
# and kubeconform's schemas). Used as is by the CI job "Kubernetes manifests".
set -euo pipefail

KUSTOMIZE_VERSION="v5.8.3"
KUBECONFORM_VERSION="v0.8.0"
# Kubernetes API version the manifests are validated against.
KUBERNETES_VERSION="${KUBERNETES_VERSION:-1.34.0}"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
template_dir="$repo_root/deploy/k8s"
tools_dir="${K8S_TOOLS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/allo-scrapper/k8s-tools}"

log() { printf '[validate-k8s] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

# ---------------------------------------------------------------- platform
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) die "unsupported OS $(uname -s) (linux or darwin)" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "unsupported architecture $(uname -m) (amd64 or arm64)" ;;
esac

# Checksums from the upstream release files (checksums.txt / CHECKSUMS).
kustomize_sha256() {
  case "$1" in
    linux_amd64) echo cb9e31198d3f63b44848bd0afc4c8efc56e6cfef9c93a4a39a211940e6decd61 ;;
    linux_arm64) echo 9867b76482cfc6d25b546abc1d2b5a32bd137505aba640649b4b378f64f6d68f ;;
    darwin_amd64) echo d08fb85846c3d977f0e2a66e7ff45f1b5264c294685e5e726e1a8bdfe0da8dee ;;
    darwin_arm64) echo 4cbb08e209d8fff47cd60bfb6407daaf5ee699f9b9295849a1065024fac2d1ef ;;
  esac
}
kubeconform_sha256() {
  case "$1" in
    linux-amd64) echo 9bc2bffbf71f261128533edaf912153948b7ff238f9a531ae6d34466ec287883 ;;
    linux-arm64) echo 1f53fc8e81258197a35e8603054162a5af1de8c5af13746c71ab680d9534ed87 ;;
    darwin-amd64) echo 71dbc87ac9f24099a62b93570e65aa06312ba6ac8aea63b7f86e9d999edf5a92 ;;
    darwin-arm64) echo f84f4dfbebf4a6b0b230385fa065a39ea35e02608c2b50d025dcf64775a69d67 ;;
  esac
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# install_tool <name> <version> <url> <sha256>: downloads, verifies and
# unpacks the tarball once; prints the path of the binary.
install_tool() {
  local name="$1" version="$2" url="$3" expected="$4"
  local dir="$tools_dir/$name-$version-$os-$arch"
  if [[ ! -x "$dir/$name" ]]; then
    log "downloading $name $version"
    local tmp
    tmp="$(mktemp -d)"
    curl -fsSL --retry 3 -o "$tmp/archive.tar.gz" "$url"
    local actual
    actual="$(sha256_of "$tmp/archive.tar.gz")"
    if [[ "$actual" != "$expected" ]]; then
      rm -rf "$tmp"
      die "checksum mismatch for $url (expected $expected, got $actual)"
    fi
    tar -xzf "$tmp/archive.tar.gz" -C "$tmp" "$name"
    mkdir -p "$dir"
    mv "$tmp/$name" "$dir/$name"
    rm -rf "$tmp"
  fi
  echo "$dir/$name"
}

kustomize="$(install_tool kustomize "$KUSTOMIZE_VERSION" \
  "https://github.com/kubernetes-sigs/kustomize/releases/download/kustomize%2F${KUSTOMIZE_VERSION}/kustomize_${KUSTOMIZE_VERSION}_${os}_${arch}.tar.gz" \
  "$(kustomize_sha256 "${os}_${arch}")")"
kubeconform="$(install_tool kubeconform "$KUBECONFORM_VERSION" \
  "https://github.com/yannh/kubeconform/releases/download/${KUBECONFORM_VERSION}/kubeconform-${os}-${arch}.tar.gz" \
  "$(kubeconform_sha256 "${os}-${arch}")")"

# ------------------------------------------------------------------ render
work="$(mktemp -d)"
# kubeconform runs in the background, where Ctrl-C does not reach it: stop it
# with the script. The exit code of the script, or its signal, is unchanged.
cleanup() {
  local pids
  pids="$(jobs -p)"
  if [[ -n "$pids" ]]; then kill $pids 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

# Only the committed template files: never the filled-in app.env / secrets.env.
cp "$template_dir"/*.yaml "$work"/
cp "$template_dir/app.env.example" "$work/app.env"
cp "$template_dir/secrets.env.example" "$work/secrets.env"

log "rendering deploy/k8s with kustomize $KUSTOMIZE_VERSION"
"$kustomize" build "$work" > "$work/rendered.yaml"

# --------------------------------------------------------------- validate
log "validating with kubeconform $KUBECONFORM_VERSION -strict (Kubernetes $KUBERNETES_VERSION)"
mkdir "$work/schemas"

# Runs kubeconform once, prints its report and returns its exit code. A run
# stuck on the network is stopped after 15 s (exit code 143, SIGTERM); macOS has
# no `timeout`. Schemas already downloaded are kept for the next run.
validate() {
  "$kubeconform" -strict -summary -cache "$work/schemas" \
    -kubernetes-version "$KUBERNETES_VERSION" "$work/rendered.yaml" > "$work/report" &
  local pid=$! start=$SECONDS status=0
  while kill -0 "$pid" 2>/dev/null; do
    if (( SECONDS - start >= 15 )) && kill "$pid" 2>/dev/null; then
      log "kubeconform was still waiting for the network after 15 s: stopped"
      break
    fi
    sleep 0.1
  done
  wait "$pid" || status=$?
  cat "$work/report"
  return "$status"
}

# True when failed downloads are the only thing the failed run reported. A
# missing schema ("could not find schema") or an invalid manifest is final.
only_downloads_failed() {
  local download_error='^[^:]* failed validation: (failed downloading schema at|error while downloading schema at|failed parsing schema from) '
  if grep -vE "$download_error|^Summary: " "$work/report" >/dev/null; then return 1; fi
  [[ "$1" -eq 143 ]] || grep -qE "$download_error" "$work/report"
}

for delay in 10 20 30 0; do
  status=0
  validate || status=$?
  if [[ "$status" -eq 0 ]]; then
    # Exit code 0 alone is not enough: every resource must have been validated.
    grep -qE 'Valid: [1-9][0-9]*, Invalid: 0, Errors: 0, Skipped: 0$' "$work/report" ||
      die "kubeconform exited with 0 but did not report that every resource is valid"
    exit 0
  fi
  only_downloads_failed "$status" || exit 1
  if [[ "$delay" -gt 0 ]]; then
    log "schema download failed (network or server problem), trying again in ${delay} s"
    sleep "$delay"
  fi
done
die "some schemas could not be downloaded after 4 attempts, so the validation is incomplete: this is a download problem, not a verdict on the manifests"
