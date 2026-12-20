set -euo pipefail
source tools/hosting/test-managers.sh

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
