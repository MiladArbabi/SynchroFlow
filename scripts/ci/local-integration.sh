#!/bin/bash
set -euo pipefail
# Exact local PostgreSQL integration suites against the current worktree.
# Usage: scripts/ci/local-integration.sh tests/integration/wms/example.test.ts [...]
#
# Isolation: the runner never mounts the worktree. Only the sanitized file list from
# local-integration-sync.js (no .env*, shopify.*.toml, .npmrc, ignored files) is streamed
# in. The host Docker socket is mounted only into the network-less inspection broker;
# test processes see the broker's allowlisted read-only socket, mounted read-only.
# Recovery: every reused resource must carry synchroflow.rc1=<id>; foreign resources abort
# the run. Owned resources that are stopped or whose spec label differs are replaced.
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$root"
if (( $# < 1 )); then echo 'Usage: scripts/ci/local-integration.sh tests/integration/...test.ts [...]' >&2; exit 2; fi
for suite in "$@"; do
  case "$suite" in tests/integration/*.test.ts) ;; *) echo "Invalid exact integration suite: $suite" >&2; exit 2;; esac
  [[ -f "$suite" ]] || { echo "Missing exact integration suite: $suite" >&2; exit 2; }
done
for tool in docker git node shasum tar; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 2; }
done
id=$(printf '%s' "$root" | shasum -a 256 | cut -c1-12)
name="sf-rc1-$id"
network="$name-net"
runner="$name-runner"
postgres="$name-pg"
proxy="$name-inspection"
volume="$name-work"
broker_volume="$name-broker"
image=node:20.20.0-bookworm
pg_image=postgres:16
lock="${TMPDIR:-/tmp}/$name.lock"
sha() { shasum -a 256 | cut -c1-64; }

# --- lock: symlink to the holder PID; stale holders (dead PID) are recovered ---
acquire_lock() {
  ln -s "$$" "$lock" 2>/dev/null && return 0
  if [[ -L "$lock" ]]; then
    local holder; holder=$(readlink "$lock" || true)
    if [[ "$holder" =~ ^[0-9]+$ ]] && ! kill -0 "$holder" 2>/dev/null; then
      [[ $(readlink "$lock" || true) == "$holder" ]] && rm -f "$lock"
      echo "RC1_RECOVERY stale_lock pid=$holder"
      ln -s "$$" "$lock" 2>/dev/null && return 0
    fi
  elif [[ -d "$lock" && -z $(ls -A "$lock") ]]; then
    # Empty directory lock left by the pre-recovery runner (no holder recorded).
    rmdir "$lock" && echo 'RC1_RECOVERY legacy_lock'
    ln -s "$$" "$lock" 2>/dev/null && return 0
  fi
  echo "RC1 runner busy: $name ($(readlink "$lock" 2>/dev/null || echo unknown))" >&2
  exit 2
}
list_file=
cleanup() {
  [[ -n "$list_file" ]] && rm -f "$list_file"
  [[ $(readlink "$lock" 2>/dev/null) == "$$" ]] && rm -f "$lock"
  return 0
}
acquire_lock
trap cleanup EXIT

total_started=$(date +%s)
started=$total_started
phase=setup
mark() { local now; now=$(date +%s); echo "RC1_TIMING phase=$phase seconds=$((now-started))"; started=$now; phase="$1"; }

# --- ownership ---
owner() {
  local fmt='{{index .Labels "synchroflow.rc1"}}'
  [[ $1 == container ]] && fmt='{{index .Config.Labels "synchroflow.rc1"}}'
  docker "$1" inspect -f "$fmt" "$2" 2>/dev/null
}
# 0 = exists and owned, 1 = absent; a foreign resource aborts before anything is touched.
owned() {
  local o
  o=$(owner "$1" "$2") || return 1
  [[ "$o" == "$id" ]] || { echo "RC1 refuses foreign $1 $2 (synchroflow.rc1=${o:-<none>})" >&2; exit 1; }
}
running_with_spec() {
  [[ $(docker inspect -f '{{.State.Running}}' "$1") == true \
    && $(docker inspect -f '{{index .Config.Labels "synchroflow.rc1.spec"}}' "$1") == "$2" ]]
}
replace_if_stale() {
  if owned container "$1"; then
    running_with_spec "$1" "$2" && return 1
    echo "RC1_RECOVERY replace container=$1"
    docker rm -f "$1" >/dev/null
  fi
  return 0
}
labels() { printf -- '--label\nsynchroflow.rc1=%s\n--label\nsynchroflow.rc1.spec=%s\n' "$id" "$1"; }

if owned network "$network"; then
  [[ $(docker network inspect -f '{{.Internal}}' "$network") == true ]] || { echo "RC1 network $network is not internal" >&2; exit 1; }
else
  docker network create --internal --label "synchroflow.rc1=$id" "$network" >/dev/null
fi
for v in "$volume" "$broker_volume"; do
  owned volume "$v" || docker volume create --label "synchroflow.rc1=$id" "$v" >/dev/null
done
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null
docker image inspect "$pg_image" >/dev/null 2>&1 || docker pull -q "$pg_image" >/dev/null
image_id=$(docker image inspect -f '{{.Id}}' "$image")
pg_image_id=$(docker image inspect -f '{{.Id}}' "$pg_image")

pg_spec=$(printf 'pg-v2|%s|%s' "$pg_image_id" "$network" | sha)
if replace_if_stale "$postgres" "$pg_spec"; then
  docker run -d --name "$postgres" $(labels "$pg_spec") --label synchroflow.disposable-test=1 \
    --network "$network" --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_USER=sf_user -e POSTGRES_PASSWORD=sf_pass -e POSTGRES_DB=synchroflow_db "$pg_image" >/dev/null
fi
runner_spec=$(printf 'runner-v2|%s|%s|%s|%s' "$image_id" "$network" "$volume" "$broker_volume" | sha)
if replace_if_stale "$runner" "$runner_spec"; then
  docker run -d --name "$runner" $(labels "$runner_spec") --network "$network" \
    -v "$volume:/work" -v "$broker_volume:/var/run:ro" -w /work "$image" sleep infinity >/dev/null
fi
pgid=$(docker inspect -f '{{.Id}}' "$postgres")
runnerid=$(docker inspect -f '{{.Id}}' "$runner")
networkid=$(docker network inspect -f '{{.Id}}' "$network")
proxy_sha=$(sha < scripts/ci/local-docker-inspection-proxy.js)
proxy_spec=$(printf 'broker-v2|%s|%s|%s|%s|%s' "$image_id" "$proxy_sha" "$pgid" "$runnerid" "$networkid" | sha)
if replace_if_stale "$proxy" "$proxy_spec"; then
  docker create --name "$proxy" $(labels "$proxy_spec") --network none --cap-drop ALL \
    --security-opt no-new-privileges -v /var/run/docker.sock:/host-docker.sock -v "$broker_volume:/broker" \
    -e RC1_POSTGRES_ID="$pgid" -e RC1_RUNNER_ID="$runnerid" -e RC1_NETWORK_ID="$networkid" \
    "$image" node /proxy.js >/dev/null
  docker cp scripts/ci/local-docker-inspection-proxy.js "$proxy:/proxy.js" >/dev/null
  docker start "$proxy" >/dev/null
fi

# Normalize network membership left by an interrupted run.
attached() { docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$runner"; }
set_runner_network() {
  local n
  for n in $(attached); do [[ "$n" == "$1" ]] || docker network disconnect "$n" "$runner"; done
  [[ " $(attached) " == *" $1 "* ]] || docker network connect "$1" "$runner"
}
set_runner_network "$network"
# Readiness: the broker answering 200 for the current Postgres and runner IDs proves its identity.
probe() {
  docker exec "$runner" node -e 'require("http").get({socketPath:"/var/run/docker.sock",path:process.argv[1]},r=>process.exit(r.statusCode===200?0:1)).on("error",()=>process.exit(1))' "$1"
}
ready=0
for attempt in {1..30}; do
  if probe "/containers/$pgid/json" 2>/dev/null && probe "/containers/$runnerid/json" 2>/dev/null; then ready=1; break; fi
  sleep 1
done
(( ready )) || { echo 'RC1 inspection broker is not serving the current identities' >&2; exit 1; }
for attempt in {1..30}; do
  docker exec "$postgres" pg_isready -U sf_user -d synchroflow_db >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$postgres" pg_isready -U sf_user -d synchroflow_db >/dev/null

# --- sanitized source delivery ---
list_file=$(mktemp)
node scripts/ci/local-integration-sync.js list "$root" > "$list_file"
COPYFILE_DISABLE=1 tar -c --null -T "$list_file" --no-xattrs --no-mac-metadata -f - \
  | docker exec -i "$runner" sh -c 'rm -rf /source && mkdir /source && tar -x -f - -C /source --no-same-owner --warning=no-unknown-keyword'
docker exec -e RC1_IMAGE_ID="$image_id" "$runner" node /source/scripts/ci/local-integration-sync.js
docker exec "$runner" rm -rf /source
mark dependencies

key() { docker exec "$runner" node -p "require('/work/.rc1-input-keys.json').$1"; }
marker() { docker exec "$runner" sh -c 'cat "/work/$1" 2>/dev/null || true' sh "$1"; }
write_marker() { docker exec "$runner" sh -c 'printf %s "$2" > "/work/$1.tmp" && mv "/work/$1.tmp" "/work/$1"' sh "$1" "$2"; }
depkey=$(key dependencies)
buildkey=$(key build)
if [[ "$depkey" != "$(marker .rc1-dependencies)" ]] || ! docker exec "$runner" test -f node_modules/.package-lock.json; then
  # Invalidate both markers before installing: an interrupted install is never accepted.
  docker exec "$runner" rm -f /work/.rc1-dependencies /work/.rc1-build
  set_runner_network bridge
  docker exec "$runner" npm ci --legacy-peer-deps --no-audit --no-fund
  set_runner_network "$network"
  docker exec "$runner" sh -c 'test -f node_modules/.package-lock.json && test -x node_modules/.bin/jest && test -x node_modules/.bin/tsc'
  write_marker .rc1-dependencies "$depkey"
  echo 'RC1_CACHE dependencies=MISS'
else echo 'RC1_CACHE dependencies=HIT'; fi
mark build
workspaces=(modules/shared packages/epistemic packages/commercial-policy packages/backend-core apps/backend)
outputs=(modules/shared/dist packages/epistemic/dist packages/commercial-policy/dist packages/backend-core/dist/index.js apps/backend/dist/bootstrap/express.js)
outputs_present() { local o; for o in "${outputs[@]}"; do docker exec "$runner" test -e "$o" || return 1; done; }
if [[ "$buildkey" != "$(marker .rc1-build)" ]] || ! outputs_present; then
  docker exec "$runner" rm -f /work/.rc1-build
  for ws in "${workspaces[@]}"; do
    docker exec "$runner" sh -c 'rm -rf "$1/dist" && find "$1" -maxdepth 2 -name "*.tsbuildinfo" -not -path "*/node_modules/*" -delete' sh "$ws"
  done
  for ws in "${workspaces[@]:0:4}"; do docker exec "$runner" npm run build -w "$ws"; done
  docker exec "$runner" sh -c 'SKIP_DEPS=1 npm run build -w apps/backend'
  outputs_present || { echo 'RC1 build outputs incomplete' >&2; exit 1; }
  write_marker .rc1-build "$buildkey"
  echo 'RC1_CACHE build=MISS'
else echo 'RC1_CACHE build=HIT'; fi
mark migrations_and_tests
set_runner_network "$network"
# The harness independently validates Docker identity, network isolation,
# migration/runtime role separation, and disposable DB cleanup.
set +e
docker exec -e PGHOST="$postgres" -e PGPORT=5432 -e PGDATABASE=synchroflow_db -e PGUSER=sf_app -e PGPASSWORD=sf_app_pass -e PGMIGRATION_USER=sf_user -e PGMIGRATION_PASSWORD=sf_pass -e SYNCHROFLOW_TEST_POSTGRES_CONTAINER_ID="$pgid" -e SYNCHROFLOW_TEST_TIMING=1 -e SYNCHROFLOW_TEST_EXECUTOR_PASSWORD=ci-synthetic-reconnect-executor-0123456789abcdef -e DISABLE_QUEUE=1 -e JWT_SECRET=ci-jwt-secret -e JWT_REFRESH_SECRET=ci-refresh-secret -e ENCRYPTION_KEY=ci-encryption-key-0123456789abcdef -e SHOPIFY_API_KEY=ci-shopify-key -e SHOPIFY_API_SECRET=ci-shopify-secret -e SHOPIFY_API_VERSION=2025-04 -e RESEND_API_KEY=re_ci_placeholder_not_used -e STRIPE_SECRET_KEY=sk_test_ci_placeholder_not_used "$runner" node scripts/with-test-db.js -- npx --no-install jest --selectProjects backend-integration --runInBand --forceExit --runTestsByPath "$@"
status=$?
set -e
mark cleanup
echo "RC1_TIMING phase=total seconds=$(($(date +%s)-total_started))"
printf 'RC1_RESULT exit=%s\n' "$status"
exit "$status"
