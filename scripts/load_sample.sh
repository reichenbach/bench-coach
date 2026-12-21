#!/usr/bin/env bash
# Seed the sample coach, roster, schedule, philosophy and opponent facts.
#
# Everything goes in through the same doors a coach and the Mac pipeline use:
# the setup forms and POST /admin/opponent_facts. Nothing writes to D1 directly.
#
#   scripts/load_sample.sh                         against wrangler dev
#   scripts/load_sample.sh https://mcp.yourdatascouting.com
#   scripts/load_sample.sh <base> --facts-only     refresh facts, leave the coach
#
# The sample coach's returning code is appended to ~/.config/yds/secrets.env as
# BENCHCOACH_SAMPLE_CODE and is never printed here. Read it with:
#   sed -n 's/^BENCHCOACH_SAMPLE_CODE=//p' ~/.config/yds/secrets.env

set -euo pipefail

BASE="${1:-http://127.0.0.1:8788}"
shift || true

ENV_FILE="${YDS_SECRETS_FILE:-$HOME/.config/yds/secrets.env}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ ! -f "$ENV_FILE" ]; then
  echo "No $ENV_FILE. Run scripts/secrets.sh first." >&2
  exit 1
fi

TOKEN="$(sed -n 's/^BENCHCOACH_ADMIN_TOKEN=//p' "$ENV_FILE" | head -n 1)"
if [ -z "$TOKEN" ]; then
  echo "No BENCHCOACH_ADMIN_TOKEN in $ENV_FILE. Run scripts/secrets.sh first." >&2
  exit 1
fi

PYTHON="${PYTHON:-python3}"
OUT="$("$PYTHON" "$ROOT/scripts/load_sample.py" --base "$BASE" --admin-token "$TOKEN" "$@")"

# Everything except the code goes to the screen. The code goes to the file.
echo "$OUT" | grep -v '^RETURNING_CODE=' || true

CODE="$(printf '%s\n' "$OUT" | sed -n 's/^RETURNING_CODE=//p')"
if [ -n "$CODE" ]; then
  umask 077
  # One line per server, so a local sample coach and a deployed one can coexist.
  KEY="BENCHCOACH_SAMPLE_CODE"
  case "$BASE" in
    http://127.0.0.1*|http://localhost*) KEY="BENCHCOACH_SAMPLE_CODE_LOCAL" ;;
  esac
  grep -v "^${KEY}=" "$ENV_FILE" > "$ENV_FILE.tmp" || true
  printf '%s=%s\n' "$KEY" "$CODE" >> "$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "Sample coach returning code written to $ENV_FILE as ${KEY}. Not printed here."
fi
