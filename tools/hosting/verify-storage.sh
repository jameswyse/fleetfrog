set -euo pipefail
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
work=${1:?Choose a new private absolute directory for the drill}
[[ $work = /* && -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} ]]
mkdir -m 700 "$work"
managers=()

cleanup() {
  unset DOCKER_HOST
  [[ ${#managers[@]} == 0 ]] || docker stop "${managers[@]}" >/dev/null
}

trap cleanup EXIT
fail() {
  echo "$1" >&2
  exit 1
}

source tools/hosting/postgres.sh

new_manager() {
  local id host deadline
  unset DOCKER_HOST
  host=$(docker info --format '{{.ID}}')
  state="$work/$1"
  export FLEETFROG_STATE="$state/installation"
  mkdir "$state"
  id=$(docker run -d --rm --network none --privileged \
    --mount "type=bind,src=$state,dst=/private" --entrypoint sh \
    docker:29-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c -ec '
      ip link add private0 type dummy
      ip addr add 192.0.2.7/24 dev private0
      ip link set private0 up
      exec dockerd --host=unix:///private/docker.sock --group="$1" \
        --feature "containerd-snapshotter=$2"
    ' sh "$(id -g)" "$2")
  managers+=("$id")
  [[ $(docker inspect --format '{{.HostConfig.NetworkMode}}' "$id") == none ]]
  export DOCKER_HOST="unix://$state/docker.sock"
  deadline=$((SECONDS + 60))
  until docker info >/dev/null 2>&1; do
    (( SECONDS < deadline )) || fail "The disposable Docker daemon did not start."
    sleep 1
  done
  [[ $(docker info --format '{{.ID}}') != "$host" ]] || fail "Docker selected the outer daemon."
  docker swarm init --advertise-addr 192.0.2.7 >/dev/null
}

query() {
  PGPASSWORD=$(cat "$FLEETFROG_STATE/$1") docker exec -e PGPASSWORD "$(postgres_task)" \
    psql -XwAt -h postgres -U "fleetfrog_$1" -d fleetfrog -c "$2"
}

verify() {
  query hub "CREATE TEMPORARY TABLE retained(id text)"
  [[ $(docker service inspect postgres --format '{{len .Endpoint.Ports}}') == 0 ]]
  [[ $(docker network inspect fleetfrog-private --format '{{.Internal}} {{.Attachable}}') == 'true false' ]]
  [[ $(query hub "SELECT body FROM history WHERE body LIKE '%fault%'") == 'synthetic fault' ]]
  [[ $(query runner 'SELECT name FROM projects') == Orchard ]]
  if query runner 'TABLE hub.history' 2>"$work/error"; then fail "The runner can read history."; fi
  grep -q 'permission denied for schema hub' "$work/error"
  if query hub 'TABLE runner.projects' 2>"$work/error"; then fail "The hub can read runner data."; fi
  grep -q 'permission denied for schema runner' "$work/error"
}

new_manager source false
(unset DOCKER_HOST; docker save postgres:17) | docker load
bash tools/hosting/storage.sh prepare
query hub "CREATE TABLE history(body text); CREATE INDEX ON history USING gin (body gin_trgm_ops);
  INSERT INTO history VALUES ('synthetic fault')"
query runner "CREATE TABLE projects(name text); INSERT INTO projects VALUES ('Orchard')"
cp "$FLEETFROG_STATE/"{hub,runner} "$work/"
bash tools/hosting/storage.sh prepare
for role in hub runner; do
  cmp -s "$work/$role" "$FLEETFROG_STATE/$role" || fail "Setup changed the $role password."
done
verify
docker run --rm --network none -v fleetfrog-hub:/data postgres:17 sh -ec '
  mkdir -m 700 /data/agent-tls
  echo synthetic-key > /data/agent-tls/private-key.pem
  echo synthetic-cert > /data/agent-tls/certificate.pem
  chmod 600 /data/agent-tls/private-key.pem
  chown -R 1000:1000 /data
  touch /data/log'
mkdir -p "$FLEETFROG_STATE/alchemy/state"
echo synthetic > "$FLEETFROG_STATE/alchemy/state/store"
touch "$FLEETFROG_STATE/alchemy/"{log,state.format.json}
writer=$(docker run -d --rm --network none postgres:17 sleep infinity)
if bash tools/hosting/storage.sh backup "$work/live"; then fail "Backup accepted a running workload."; fi
docker stop "$writer" >/dev/null
bash tools/hosting/storage.sh backup "$work/backup"
new_manager restored true
if FLEETFROG_STATE="$work/source/installation" bash tools/hosting/storage.sh check; then
  fail "A different manager accepted the source installation."
fi
cp -r "$work/backup" "$work/incomplete"
head -1 "$work/backup/checksums" > "$work/incomplete/checksums"
if bash tools/hosting/storage.sh restore "$work/incomplete"; then
  fail "Restore accepted a partial checksum list."
fi
bash tools/hosting/storage.sh restore "$work/backup"
verify
[[ $(cat "$FLEETFROG_STATE/alchemy/state/store") == synthetic ]]
[[ ! -e $FLEETFROG_STATE/alchemy/log && -e $FLEETFROG_STATE/quarantined ]]
image=$(docker inspect --format '{{.Image}}' "$(postgres_task)")
docker run --rm --network none -v fleetfrog-hub:/data:ro "$image" sh -ec '
  test "$(stat -c %u /data)" = 1000
  test "$(stat -c %u:%a /data/agent-tls)" = 1000:700
  test "$(stat -c %u:%a /data/agent-tls/private-key.pem)" = 1000:600
  test "$(cat /data/agent-tls/private-key.pem)" = synthetic-key
  test "$(cat /data/agent-tls/certificate.pem)" = synthetic-cert
  test ! -e /data/log'
[[ $(docker service ls --format '{{.Name}}') == postgres ]]
mv "$FLEETFROG_STATE/runner" "$work/saved-runner"
if bash tools/hosting/storage.sh prepare; then fail "Setup replaced a missing credential."; fi
mv "$work/saved-runner" "$FLEETFROG_STATE/runner"
bash tools/hosting/storage.sh check
echo "The restore preserved data, role isolation and credentials."
