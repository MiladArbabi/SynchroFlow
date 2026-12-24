#!/bin/bash
# GH-1392 physical phone session. See README.md. Everything runs on this Mac; only `open` makes an address others can reach.
#   up | bundle | open | close | pick Sam | count Sam | cancel <pick> | stock | result <pick> | counts | people | labels | status | down
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(git -C "$here" rev-parse --show-toplevel); cd "$root"
id=gh1392phone; name="sf-phone-$id"; run="$HOME/.lasyncro/gh1392-phone-session"; deps=${DEPS_VOLUME:-sf-rc1-c6b17d4f7974-work}; image=node:20.20.0-bookworm
ask() { curl -sS --fail-with-body -m 60 "http://127.0.0.1:13993/$1"; echo; }
owned() { [[ $(docker inspect -f '{{index .Config.Labels "synchroflow.rc1"}}' "$name-$1" 2>/dev/null) == "$id" ]]; }
alive() { [[ -f "$run/$1.pid" ]] && kill -0 "$(cat "$run/$1.pid")" 2>/dev/null; }
# Stops a process only if this script started it and it is still the same program.
halt() { if alive "$1" && ps -p "$(cat "$run/$1.pid")" -o command= | grep -q "$2"; then kill "$(cat "$run/$1.pid")"; fi; rm -f "$run/$1.pid"; }
case "${1:-}" in
up)
  for p in 5491 5492 13992 13993; do ! lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null || { echo "Port $p is in use. Run: session.sh down" >&2; exit 1; }; done
  mkdir -p "$run"; chmod 700 "$run"; cp "$here/session-server.test.ts.txt" "$run/session-server.test.ts"
  # The canonical disposable-database runner under its own name, so it never touches another workstream's.
  sed -E -e "s#^root=.*#root=$root#" -e "s#^id=.*#id=$id#" -e 's#^name=.*#name="sf-phone-$id"#' -e 's#^  \[\[ -f "\$suite" \]\].*#  :#' \
    -e 's#network create --internal --label#network create --internal --subnet 10.213.77.0/28 --label#' \
    -e "s#^mark dependencies\$#docker cp \"$run/session-server.test.ts\" \"\$runner:/work/tests/integration/wms/zz-phone-session.test.ts\" >/dev/null; mark dependencies#" scripts/ci/local-integration.sh > "$run/run.sh"
  [[ $(diff scripts/ci/local-integration.sh "$run/run.sh" | grep -c '^>') == 6 ]] || { echo 'local-integration.sh changed: check the six replacements' >&2; exit 1; }
  if ! docker volume inspect "$name-work" >/dev/null 2>&1; then
    docker volume create --label "synchroflow.rc1=$id" "$name-work" >/dev/null
    # Read-only copy of installed packages, to save a long install. Without it the runner installs them itself.
    if docker volume inspect "$deps" >/dev/null 2>&1; then docker run --rm -v "$deps:/src:ro" -v "$name-work:/dst" $image sh -c 'cd /src && tar cf - . | tar xf - -C /dst'; fi
  fi
  # Left by a run that was stopped without `down`.
  docker exec "$name-runner" rm -f /tmp/phone-session-ready 2>/dev/null || true; if owned fwd; then docker rm -f "$name-fwd" >/dev/null; fi
  nohup bash "$run/run.sh" tests/integration/wms/zz-phone-session.test.ts > "$run/server.log" 2>&1 & echo $! > "$run/server.pid"
  nohup caffeinate -i -w "$(cat "$run/server.pid")" >/dev/null 2>&1 &
  for _ in {1..120}; do docker exec "$name-runner" test -f /tmp/phone-session-ready 2>/dev/null && break; alive server || { tail -40 "$run/server.log"; exit 1; }; sleep 3; done
  docker exec "$name-runner" test -f /tmp/phone-session-ready || { echo 'Not ready in 6 minutes. See server.log' >&2; exit 1; }
  docker run -d --name "$name-fwd" --label "synchroflow.rc1=$id" -p 127.0.0.1:13992:13992 -p 127.0.0.1:13993:13993 $image node -e "for(const p of [13992,13993])require('net').createServer(a=>{const b=require('net').connect(p,'$name-runner');a.pipe(b).pipe(a);a.on('error',()=>b.destroy());b.on('error',()=>a.destroy())}).listen(p,'0.0.0.0')" >/dev/null
  docker network connect "$name-net" "$name-fwd"
  nohup node "$here/gateway.mjs" "$root" "$run/app" "$run/requests.log" > "$run/gateway.log" 2>&1 & echo $! > "$run/gateway.pid"
  for _ in {1..20}; do ask people > "$run/people.json" 2>/dev/null && break; sleep 1; done; chmod 600 "$run/people.json"
  "$0" labels; echo "READY. Computer: http://127.0.0.1:5491/login  Sign-in details: $run/people.json" ;;
bundle) mkdir -p "$run"; node "$here/bundle.mjs" "$root" "$run/app" ;;
open) # Makes the phone page reachable from the internet until `close`.
  [[ -f "$run/app/index.html" ]] || { echo 'Run: session.sh bundle' >&2; exit 1; }; alive tunnel && { echo 'Already open'; exit 1; }
  nohup cloudflared tunnel --no-autoupdate --url http://127.0.0.1:5492 > "$run/tunnel.log" 2>&1 & echo $! > "$run/tunnel.pid"
  for _ in {1..30}; do url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$run/tunnel.log" | head -1 || true); [[ -n "$url" ]] && break; sleep 1; done
  [[ -n "$url" ]] || { halt tunnel cloudflared; echo 'No address. See tunnel.log' >&2; exit 1; }; ask "address?url=$url" ;;
close) halt tunnel cloudflared; echo 'Address closed' ;;
labels) ask labels | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>require("fs").writeFileSync(process.argv[1],Buffer.from(JSON.parse(s),"base64")))' "$run/labels.pdf"; echo "Labels: $run/labels.pdf" ;;
pick|count) ask "$1?worker=${2:?Sam or Alex}" ;;
cancel|result) ask "$1?pick=${2:?pick id}" ;;
stock|counts|people|codes) ask "$1" ;;
status) for p in server gateway tunnel; do alive $p && echo "$p running" || echo "$p stopped"; done ;;
down)
  halt tunnel cloudflared; halt gateway gateway.mjs; curl -s -m 5 http://127.0.0.1:13993/stop >/dev/null || true
  for _ in {1..40}; do alive server || break; sleep 1; done; grep -E 'TEST_DB_CLEANUP|RC1_RESULT' "$run/server.log" || echo 'No cleanup line in server.log'; halt server run.sh
  for c in fwd inspection runner pg; do if owned $c; then docker rm -f "$name-$c" >/dev/null; fi; done
  docker network rm "$name-net" >/dev/null 2>&1 || true; docker volume rm "$name-work" "$name-broker" >/dev/null 2>&1 || true
  rm -f "$run/people.json"; echo "left: $(docker ps -aq --filter "label=synchroflow.rc1=$id" | wc -l | tr -d ' ') containers, $(docker volume ls -q | grep -c "$name" || true) volumes, $(docker network ls | grep -c "$name" || true) networks" ;;
*) sed -n 2,3p "$0"; exit 2 ;;
esac
