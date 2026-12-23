set -euo pipefail
source tools/hosting/test-managers.sh
source tools/hosting/services.sh

archive=${2:?Supply the hub image archive}
[[ -s $archive && -x apps/agent/dist/fleetfrog ]] || fail "Build the hub image and Rust agent first."

host() {
  bash tools/hosting/host.sh "$@"
}

probe() {
  docker exec -i "$(task_id Hub)" node --input-type=module -e "$(cat tools/projects-cluster/probe.mjs)" "$1"
}

machines() {
  docker exec -i "$(task_id Hub)" node --input-type=module -e "$(cat tools/projects-cluster/machines.mjs)" "$1" < "$work/client"
}

copy_agent() {
  docker exec -i "$(task_id Hub)" sh -ec 'umask 077; cat > /tmp/fleetfrog; chmod 700 /tmp/fleetfrog' < apps/agent/dist/fleetfrog
}

run_agent() {
  docker exec -d "$(task_id Hub)" sh -ec '
    cd "/tmp/$1"
    exec env -i PATH="$PATH" HOME="$PWD" FLEETFROG_INSTANCE=dev FLEETFROG_CONFIG_DIR="$PWD" /tmp/fleetfrog run > connection 2>&1
  ' sh "$1"
}

check_agents() {
  local seen deadline expected=2
  if [[ $1 == restored ]]; then expected=1; fi
  seen=$(admin -Atc 'SELECT max(last_seen_at) FROM hub.machines')
  run_agent retained
  run_agent removed
  deadline=$((SECONDS + 45))
  until [[ $(admin -Atc "SELECT min(last_seen_at) FROM hub.machines HAVING count(last_seen_at)=$expected") > "$seen" ]]; do
    (( SECONDS < deadline )) || fail "Paired agents did not reconnect."
    sleep 1
  done
  if [[ $1 == restored ]]; then
    until docker exec "$(task_id Hub)" grep -q 'no longer recognises this machine' /tmp/removed/connection; do
      (( SECONDS < deadline )) || fail "The removed machine did not receive a refusal."
      sleep 1
    done
  fi
}

identity() {
  docker service ls -q | sort
  docker exec "$(task_id Hub)" sha256sum /data/agent-tls/certificate.pem
  docker exec "$(task_id RunnerPool)" sh -ec 'printf %s "${CLUSTER_GATEWAY_TOKEN:?}" | sha256sum'
}

verify() {
  local service network
  network=$(docker network inspect fleetfrog-private --format '{{.Id}}')
  for service in postgres "$(service_name Hub)" "$(service_name RunnerPool)"; do
    [[ $(docker service inspect "$service" --format '{{len .Endpoint.Ports}} {{range .Spec.TaskTemplate.Networks}}{{.Target}}{{end}}') == "0 $network" ]] ||
      fail "Each service must use only the private overlay and publish no ports."
  done
  probe checkpoint < "$work/client" | cmp "$work/project.sha256" -
  probe verify < "$work/client"
  [[ $(admin -Atc "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = 'fleetfrog' AND usename = 'fleetfrog_runner')
    AND EXISTS (SELECT FROM pg_tables WHERE schemaname = 'runner' AND tableowner = 'fleetfrog_runner')") == t ]] ||
    fail "Check the runner database role and schema."
  [[ $(admin -Atc "SELECT to_regclass('hub.projects') IS NOT NULL
    AND to_regclass('hub.history_sessions') IS NOT NULL
    AND NOT has_schema_privilege('fleetfrog_runner','hub','USAGE,CREATE')
    AND NOT EXISTS (
      SELECT FROM pg_class WHERE relnamespace='hub'::regnamespace AND relkind IN ('r','p','v','m','f')
      AND (has_table_privilege('fleetfrog_runner',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege('fleetfrog_runner',oid,'SELECT,INSERT,UPDATE,REFERENCES')))") == t ]] ||
    fail "Check that the runner has no access to hub tables."
}

runner_base=node:26.15.1-trixie-slim
new_manager source false
(unset DOCKER_HOST; docker save postgres:17 "$runner_base") | docker load
pnpm exec node --input-type=module -e "$(cat tools/projects-cluster/probe.mjs)" owner > "$work/owner"
if host install < "$work/owner"; then fail "Installation ignored a missing hub image."; fi
[[ ! -e $FLEETFROG_STATE && -z $(docker service ls -q) ]]
docker load -i "$archive"
if host install <<< '{"email":"orchard@example.com","displayName":"Orchard","password":"short"}'; then
  fail "Setup accepted a short password."
fi
[[ ! -e $FLEETFROG_STATE && -z $(docker service ls -q) ]]
host install < "$work/owner"
probe write < "$work/owner" > "$work/client"
probe checkpoint < "$work/client" > "$work/project.sha256"
probe library-save < "$work/client"
identity > "$work/identity"
gateway="$FLEETFROG_STATE/alchemy/state/FleetFrogProjects/v1/RunnerGatewayToken.json"
mv "$gateway" "$work/gateway"
if host install </dev/null; then fail "Installation accepted a missing runner credential."; fi
mv "$work/gateway" "$gateway"
host install < /dev/null
identity | cmp "$work/identity" -
verify

(unset DOCKER_HOST; docker restart --timeout 90 "${managers[0]}" >/dev/null)
deadline=$((SECONDS + 120))
until [[ $(docker service ls --format '{{.Replicas}}' 2>/dev/null) == $'1/1\n1/1\n1/1' ]] &&
  docker exec "$(task_id Hub)" node -e 'fetch("http://127.0.0.1:7420/auth/session").then(r => process.exit(r.ok ? 0 : 1))' >/dev/null 2>&1; do
  (( SECONDS < deadline )) || fail "Services did not return after the private manager restarted."
  sleep 1
done
host check
identity | cmp "$work/identity" -
verify

runner=$(task_id RunnerPool)
image=$(docker inspect "$runner" --format '{{.Image}}')
status=0
docker run --rm --network none -e CLUSTER_DATABASE_URL=unused "$image" 2>"$work/missing-token" || status=$?
if [[ $status != 2 ]] || ! grep -q CLUSTER_GATEWAY_TOKEN "$work/missing-token"; then
  fail "The runner did not refuse missing gateway credentials."
fi
docker kill --signal KILL "$runner" >/dev/null
deadline=$((SECONDS + 120))
until [[ -n $(task_id RunnerPool) && $(task_id RunnerPool) != "$runner" ]]; do
  (( SECONDS < deadline )) || fail "Swarm did not replace the runner."
  sleep 1
done
verify
copy_agent
machines pair > "$work/retained"
check_agents source
project=$(pnpm exec node -p 'JSON.parse(require("node:fs").readFileSync(0)).command.projectId' < "$work/client")
[[ $project =~ ^[0-9a-f-]{36}$ ]]
admin -c "WITH saved AS (
  INSERT INTO hub.history_sessions(owner, session, assigned_project, machine, events, target)
  SELECT u.id, gen_random_uuid(), '$project', m.id, 1, 1
  FROM hub.users u CROSS JOIN hub.machines m RETURNING owner, session, machine
)
INSERT INTO hub.history_events(owner, session, ordinal, kind, body, details)
SELECT owner, session, 0, 'user', 'Orchard recovery ' || machine,
       '{\"kind\":\"user\",\"at\":null,\"model\":null,\"turn\":null}'
FROM saved"
docker exec "$(task_id Hub)" tar -C /tmp -cf - retained/agent.json removed/agent.json > "$work/pairings"
if host upgrade; then fail "Upgrade proceeded without a stopped backup."; fi
hub=$(task_id Hub)
stray=$(docker run -d --network none postgres:17 sleep infinity)
if host backup "$work/failed"; then fail "The backup ignored another running container."; fi
docker rm -f "$stray" >/dev/null
[[ ! -e $work/failed && $(task_id Hub) != "$hub" ]]
verify
host backup "$work/backup"
printf 'FROM fleetfrog-hub:v1\nLABEL drill=upgrade\n' | docker build --network none -t fleetfrog-hub:v1 - > "$work/build" 2>&1
records=("$FLEETFROG_STATE"/{installed,image,backup})
before=$(cat "${records[@]}")
docker tag "$runner_base" runner-base
docker image rm "$runner_base" >/dev/null
if host upgrade; then fail "Upgrade started without the runner's base image."; fi
[[ $(cat "${records[@]}") == "$before" ]]
docker tag runner-base "$runner_base"
host upgrade
[[ $(docker inspect "$(task_id Hub)" --format '{{.Config.Labels.drill}}') == upgrade ]]
identity | cmp "$work/identity" -
verify
probe library-read < "$work/client"
docker exec -i "$(task_id Hub)" tar -C /tmp -xf - < "$work/pairings"
probe revoke < "$work/client" > "$work/purges"
machines remove
[[ $(admin -Atc 'SELECT count(*) FROM hub.machines') == 1 ]]
mv "$FLEETFROG_STATE/runner" "$work/missing-runner"
host stop
mv "$work/missing-runner" "$FLEETFROG_STATE/runner"
[[ $(docker service ls --format '{{.Name}} {{.Replicas}}' | grep -v ' 0/0$') == 'postgres 1/1' ]]
library="$work/source/library"
mkdir -m 777 "$library"
if host library "$library"; then fail "The Library moved before its files were copied."; fi
docker run --rm --network none --user 1000:1000 --entrypoint cp \
  --mount type=volume,source=fleetfrog-library,target=/library,readonly --mount "type=bind,source=$library,target=/to" \
  "$(cat "$FLEETFROG_STATE/image")" -R /library/. /to
mv "$library/items" "$library/copied"
mkdir -m 755 "$library/items"
if host library "$library"; then fail "The Library moved without its files."; fi
rmdir "$library/items"
mv "$library/copied" "$library/items"
host library "$library"
host start
probe library-read < "$work/client"
[[ $(docker service inspect "$(service_name Hub)" --format '{{range .Spec.TaskTemplate.ContainerSpec.Mounts}}{{.Source}} {{end}}') == *"$library "* ]]
if host library empty; then fail "The Library changed while the hub was running."; fi
host stop
echo "The Library kept its files through an upgrade and a move to a folder."

new_manager restored true
host restore "$work/backup"
if host start; then fail "The restored applications started before approval."; fi
[[ $(docker service ls --format '{{.Name}}') == postgres ]]
[[ $(admin -Atc 'SELECT count(*) FROM hub.machines') == 2 ]]
[[ $(admin -Atc 'SELECT count(*) FROM hub.project_grants') == 0 ]]
[[ $(admin -Atc 'SELECT quarantined FROM hub.history_access') == t ]]
[[ $(admin -Atc 'SELECT count(*) FROM hub.history_sessions WHERE NOT purged') == 2 ]]
[[ $(stat -c %a "$FLEETFROG_STATE/access") == 600 ]]
echo '["00000000-0000-0000-0000-000000000000"]' > "$work/unknown"
echo '[]' > "$work/empty"
echo '[{}]' > "$work/incomplete"
printf '[\0]' > "$work/invalid"
if host approve "$work/unknown" "$work/purges"; then fail "An unknown machine passed review."; fi
if host approve "$work/retained"; then fail "Approval skipped the purge record."; fi
if host approve "$work/empty" "$work/incomplete"; then fail "An incomplete purge passed review."; fi
if host approve "$work/invalid" "$work/empty"; then fail "An invalid inventory passed review."; fi
if host approve "$work/empty" "$work/invalid"; then fail "An invalid purge record passed review."; fi
[[ $(admin -Atc 'SELECT count(*) FROM hub.machines') == 2 ]]
[[ $(admin -Atc 'SELECT quarantined FROM hub.history_access') == t ]]
[[ $(admin -Atc 'SELECT count(*) FROM hub.history_sessions WHERE NOT purged') == 2 ]]
printf '%131072s' ' ' >> "$work/purges"
host approve "$work/retained" "$work/purges"
[[ $(admin -Atc 'SELECT quarantined FROM hub.history_access') == f ]]
[[ $(admin -Atc 'SELECT count(*) FROM hub.history_sessions WHERE purged') == 2 ]]
echo "Recovery applied both purges, including the session missing from the backup."
if host publish; then fail "Publication bypassed private startup."; fi
mkdir -m 777 "$work/restored/library"
if host library "$work/restored/library"; then fail "The Library moved to an empty folder while its files were away."; fi
host library empty
[[ $(admin -Atc 'SELECT claimed FROM hub.library_storage') == f ]]
host start
docker exec -i "$(task_id Hub)" tar -C /tmp -xf - < "$work/pairings"
probe recover < "$work/client" > "$work/recovered"
mv "$work/recovered" "$work/client"
verify
copy_agent
check_agents restored
echo "The retained agent reconnected. The removed agent, old owner session and revoked grants were refused."

host stop
docker service update --detach --no-resolve-image \
  --publish-add target=7420,published=17420,mode=host "$(service_name Hub)" >/dev/null
host start
verify

host publish
host check
[[ $(docker service inspect "$(service_name Hub)" --format '{{range .Endpoint.Ports}}{{.PublishedPort}} {{end}}' | xargs -n1 | sort) == $'17420\n17421' ]]
for service in postgres "$(service_name RunnerPool)"; do
  [[ $(docker service inspect "$service" --format '{{len .Endpoint.Ports}}') == 0 ]]
done
(
  unset DOCKER_HOST
  docker exec "${managers[1]}" wget -T 5 -qO - http://192.0.2.7:17420/auth/session | grep -q SignedOut
  docker exec "${managers[1]}" openssl s_client -connect 192.0.2.7:17421 </dev/null 2>/dev/null |
    openssl x509 -outform DER | sha256sum | cut -d' ' -f1 > "$work/served"
)
docker exec "$(task_id Hub)" cat /data/agent-tls/certificate.pem | openssl x509 -outform DER | sha256sum | cut -d' ' -f1 | cmp "$work/served" -
echo "The private node reached the signed-out dashboard and the agent TLS listener."
host stop

new_manager unpaired false
host restore "$work/backup"
host approve "$work/empty" "$work/empty"
[[ $(admin -Atc 'SELECT count(*) FROM hub.machines') == 0 ]]
echo "An explicit empty inventory removed every restored pairing."
