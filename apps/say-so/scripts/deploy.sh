#!/usr/bin/env bash
# Puts Say-So on a Fly Sprite, signed in with `fly auth login`:   bash apps/say-so/scripts/deploy.sh
# No key is sent along: the services are reached through connectors (Fly dashboard > Sprites > Connectors). What goes
# there is your number, name, mail and time zone, read from the .env of this repository, on stdin.
# The address stays private until:   fly sprites config update -s say-so --url-auth public
set -euo pipefail
cd "$(dirname "$0")/.."
SPRITE=${SPRITE:-say-so} FLY=$(command -v flyctl || command -v fly) APP=/home/sprite/say-so
on() { "$FLY" sprites exec -s "$SPRITE" -- bash -lc "$1"; }
"$FLY" sprites list | grep -qxE "\s*$SPRITE(\s.*)?" || { "$FLY" sprites create --skip-console --max-cpus 2 --max-ram-gb 2 --idle-timeout 2m "$SPRITE"; "$FLY" sprites spend-limit set "$SPRITE" "${SPEND_LIMIT:-2}"; }
url=$("$FLY" sprites info "$SPRITE" | grep -oE 'https://[A-Za-z0-9.-]+\.sprites\.app' | head -1)
[ -n "$url" ] || { echo "The Sprite's address could not be read" >&2; exit 1; }
tar czf - package.json src public | "$FLY" sprites exec -s "$SPRITE" --stdin -- bash -c "mkdir -p $APP && tar xzf - -C $APP"
from() { tr -d '\r' < ../../.env | sed -nE "s/^$1=[\"']?([^\"']*)[\"']?$/\1/p" | head -1; }
{ printf 'OWNER_PHONE=%s\nOWNER_NAME=%s\nOWNER_EMAIL=%s\nTIME_ZONE=%s\n' "$(from OWNER_PHONE_NUMBER)" "$(from OWNER_NAME | cut -d' ' -f1)" "$(from OWNER_EMAIL)" "${TIME_ZONE:-Asia/Kolkata}"; } |
  "$FLY" sprites exec -s "$SPRITE" --stdin -- bash -c "cd $APP && umask 077 && old=\$(grep '^APP_SECRET=' .env 2>/dev/null || echo APP_SECRET=\$(openssl rand -hex 32)) && { cat; echo \"\$old\"; echo PUBLIC_URL=$url; echo DATA_DIR=$APP/data; echo PORT=8080; } > .env.new && mv .env.new .env"
on "cd $APP && ((sprite-env services list | grep -qw web && sprite-env services restart web) || sprite-env services create web --cmd node --args --env-file=$APP/.env,--experimental-strip-types,--disable-warning=ExperimentalWarning,$APP/src/server.ts --http-port 8080) >/dev/null; sleep 2; curl -sf localhost:8080/health && echo && curl -s localhost:8080/api/hello"
echo; echo "At $url"
