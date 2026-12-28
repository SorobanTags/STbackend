#!/usr/bin/env bash
# Usage: scripts/blue-green-deploy.sh <image>
# Starts <image> on the idle colour, waits for health, then switches traffic.
# To roll back, deploy the previous image again.
set -euo pipefail

IMAGE="${1:?usage: blue-green-deploy.sh <image>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UPSTREAM_DIR="$ROOT/deploy/nginx/upstream"
ACTIVE="$UPSTREAM_DIR/active.conf"
SMOKE_URL="${SMOKE_URL:-http://127.0.0.1:${PROXY_PORT:-80}/api/v1/health}"

compose() { docker compose -f "$ROOT/deploy/docker-compose.blue-green.yml" "$@"; }

point_to() {
  # Write then rename, so nginx never reads a partial file.
  printf 'upstream app { server app-%s:3000; keepalive 32; }\n' "$1" > "$ACTIVE.tmp"
  mv "$ACTIVE.tmp" "$ACTIVE"
}

reload_proxy() {
  compose exec -T proxy nginx -t && compose exec -T proxy nginx -s reload
}

mkdir -p "$UPSTREAM_DIR"
exec 9> "$UPSTREAM_DIR/.lock"
flock -n 9 || { echo "Another deployment is running" >&2; exit 1; }

current=""
if [ -f "$ACTIVE" ]; then
  current="$(sed -n 's/.*server app-\(blue\|green\):.*/\1/p' "$ACTIVE")"
fi
if [ "$current" = blue ]; then next=green; else next=blue; fi

export BLUE_IMAGE="$IMAGE" GREEN_IMAGE="$IMAGE"
echo "Active: ${current:-none}; deploying $IMAGE to $next"

# Migrations must be backwards compatible: the old colour is still serving.
compose run --rm --no-deps "app-$next" npx prisma migrate deploy

if ! compose up -d --no-deps --force-recreate --wait --wait-timeout 120 "app-$next"; then
  echo "app-$next never became healthy; traffic was not switched" >&2
  compose logs --tail 50 "app-$next" >&2 || true
  compose stop "app-$next"
  exit 1
fi

switch() {
  point_to "$next"
  compose up -d --no-deps --no-recreate proxy && reload_proxy &&
    curl -fsS --retry 5 --retry-delay 2 --retry-all-errors --max-time 10 -o /dev/null "$SMOKE_URL"
}

if ! switch; then
  echo "Switch to $next failed" >&2
  if [ -n "$current" ]; then
    point_to "$current"
    reload_proxy
    compose stop "app-$next"
    echo "Traffic restored to $current" >&2
  else
    rm -f "$ACTIVE"
  fi
  exit 1
fi

if [ -n "$current" ]; then compose stop "app-$current"; fi
echo "Deployment complete: $next is live"
