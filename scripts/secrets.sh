#!/usr/bin/env bash
# Put Bench Coach's two secrets into Cloudflare.
#
# Values live in ~/.config/yds/secrets.env, mode 600, and nowhere else. If a
# value is missing this script makes one with openssl and appends it. Nothing
# is ever printed: the script says which name it handled, never the value.
#
#   BENCHCOACH_SIGNING_KEY   signs sign-in cookies and hashes sign-in codes
#   BENCHCOACH_ADMIN_TOKEN   bearer token for POST /admin/opponent_facts
#
# They are uploaded to the worker as OAUTH_SIGNING_KEY and ADMIN_TOKEN.
#
# Usage:
#   scripts/secrets.sh            generate if missing, then upload both
#   scripts/secrets.sh --local    generate if missing, write .dev.vars only
#   scripts/secrets.sh --show-admin-token   print the admin token, on purpose

set -euo pipefail

ENV_FILE="${YDS_SECRETS_FILE:-$HOME/.config/yds/secrets.env}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

mkdir -p "$(dirname "$ENV_FILE")"
chmod 700 "$(dirname "$ENV_FILE")" 2>/dev/null || true
[ -f "$ENV_FILE" ] || : > "$ENV_FILE"
chmod 600 "$ENV_FILE"

ensure() {
  local name="$1"
  if grep -q "^${name}=" "$ENV_FILE"; then
    echo "  ${name}: already on file"
    return
  fi
  printf '%s=%s\n' "$name" "$(openssl rand -base64 39 | tr -d '\n' | tr '+/' '-_')" >> "$ENV_FILE"
  echo "  ${name}: generated and appended"
}

read_value() {
  # Reads one value without echoing it.
  sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1
}

echo "Secrets file: $ENV_FILE"
ensure BENCHCOACH_SIGNING_KEY
ensure BENCHCOACH_ADMIN_TOKEN
chmod 600 "$ENV_FILE"

case "${1:-}" in
  --show-admin-token)
    read_value BENCHCOACH_ADMIN_TOKEN
    exit 0
    ;;
  --local)
    umask 077
    {
      printf 'OAUTH_SIGNING_KEY=%s\n' "$(read_value BENCHCOACH_SIGNING_KEY)"
      printf 'ADMIN_TOKEN=%s\n' "$(read_value BENCHCOACH_ADMIN_TOKEN)"
    } > "$ROOT/.dev.vars"
    echo "Wrote $ROOT/.dev.vars for wrangler dev. It is gitignored."
    exit 0
    ;;
esac

cd "$ROOT"
printf '%s' "$(read_value BENCHCOACH_SIGNING_KEY)" | npx wrangler secret put OAUTH_SIGNING_KEY >/dev/null
echo "  uploaded OAUTH_SIGNING_KEY"
printf '%s' "$(read_value BENCHCOACH_ADMIN_TOKEN)" | npx wrangler secret put ADMIN_TOKEN >/dev/null
echo "  uploaded ADMIN_TOKEN"
echo "Done. No value was printed."
