#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${INFISICAL_PROJECT_ID:-5588f971-1fcd-43f6-bc1e-65c98624c23b}"
ENV_SLUG="${INFISICAL_ENV:-dev}"
SECRET_PATH="${INFISICAL_PATH:-/}"

if ! command -v infisical >/dev/null 2>&1; then
  echo "error: infisical CLI not found. Install it from https://infisical.com/docs/cli/overview" >&2
  exit 1
fi

TOKEN_ARGS=()
if [ -n "${INFISICAL_TOKEN:-}" ]; then
  TOKEN_ARGS=(--token "$INFISICAL_TOKEN")
elif [ -n "${INFISICAL_CLIENT_ID:-}" ] && [ -n "${INFISICAL_CLIENT_SECRET:-}" ]; then
  INFISICAL_TOKEN="$(infisical login --method=universal-auth \
    --client-id="$INFISICAL_CLIENT_ID" \
    --client-secret="$INFISICAL_CLIENT_SECRET" \
    --plain --silent)"
  export INFISICAL_TOKEN
  TOKEN_ARGS=(--token "$INFISICAL_TOKEN")
fi

if [ "${1:-}" = "--export-keys" ]; then
  infisical export \
    --projectId "$PROJECT_ID" \
    --env "$ENV_SLUG" \
    --path "$SECRET_PATH" \
    ${TOKEN_ARGS[@]+"${TOKEN_ARGS[@]}"} \
    --format json \
    | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.map((s) => s.key).sort().join("\n"));'
  exit 0
fi

if [ "${1:-}" = "--" ]; then
  shift
fi

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/with-infisical.sh [--export-keys | -- <command>...]" >&2
  exit 2
fi

exec infisical run \
  --projectId "$PROJECT_ID" \
  --env "$ENV_SLUG" \
  --path "$SECRET_PATH" \
  ${TOKEN_ARGS[@]+"${TOKEN_ARGS[@]}"} \
  -- sh -c '
    [ -z "${CLOUDFLARE_API_TOKEN:-}" ] && [ -n "${cloudflare_api_token:-}" ] && export CLOUDFLARE_API_TOKEN="$cloudflare_api_token"
    [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ] && [ -n "${cloudflare_account_id:-}" ] && export CLOUDFLARE_ACCOUNT_ID="$cloudflare_account_id"
    [ -z "${CLOUDFLARE_D1_DATABASE_ID:-}" ] && [ -n "${cloudflare_d1_database_id:-}" ] && export CLOUDFLARE_D1_DATABASE_ID="$cloudflare_d1_database_id"
    exec "$@"
  ' _ "$@"
