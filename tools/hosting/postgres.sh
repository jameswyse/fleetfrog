postgres_task() {
  docker ps -q --filter label=com.docker.swarm.service.name=postgres
}

admin() {
  docker exec "$(postgres_task)" psql -X -v ON_ERROR_STOP=1 -U postgres -d fleetfrog "$@"
}

check_database() {
  local role password task
  task=$(postgres_task)
  [[ -n $task ]] || fail "Postgres is offline. Check the service or retry a failed restore on a fresh manager."
  for role in hub runner; do
    password=$(cat "$FLEETFROG_STATE/$role" 2>/dev/null) || fail "Restore the missing $role credential."
    [[ $password =~ ^[a-f0-9]{64}$ ]] || fail "Restore the missing or invalid $role credential."
    [[ $(PGPASSWORD="$password" docker exec -e PGPASSWORD "$task" \
      psql -XwAt -h postgres -U "fleetfrog_$role" -d fleetfrog -c 'SELECT current_schema()') == "$role" ]] ||
      fail "Check the $role password, database and schema."
  done
}

start_database() {
  local deadline
  docker network create --driver overlay --internal fleetfrog-private >/dev/null
  docker volume create fleetfrog-postgres >/dev/null
  openssl rand -hex 32 | docker secret create postgres-password - >/dev/null
  docker service create --quiet --detach --no-resolve-image --name postgres \
    --network fleetfrog-private --mount type=volume,source=fleetfrog-postgres,target=/var/lib/postgresql/data \
    --secret postgres-password --env POSTGRES_PASSWORD_FILE=/run/secrets/postgres-password \
    --env POSTGRES_DB=fleetfrog --stop-grace-period 1m "$1" \
    -c log_min_error_statement=panic -c log_error_verbosity=terse >/dev/null
  deadline=$((SECONDS + 90))
  until docker exec "$(postgres_task)" pg_isready -h 127.0.0.1 -U postgres -d fleetfrog >/dev/null 2>&1; do
    (( SECONDS < deadline )) || fail "Postgres did not start. Check the image and volume."
    sleep 1
  done
  HUB_PASSWORD=$(cat "$FLEETFROG_STATE/hub") RUNNER_PASSWORD=$(cat "$FLEETFROG_STATE/runner") \
    docker exec -i -e HUB_PASSWORD -e RUNNER_PASSWORD "$(postgres_task)" \
    psql -Xq -v ON_ERROR_STOP=1 -U postgres -d fleetfrog < tools/hosting/roles.sql 2>/dev/null ||
    fail "Postgres could not initialise the roles. Start again on a fresh manager."
}

create_database() {
  openssl rand -hex 32 > "$FLEETFROG_STATE/hub"
  openssl rand -hex 32 > "$FLEETFROG_STATE/runner"
  start_database "$1"
  admin -q -1 -c 'CREATE EXTENSION pg_trgm WITH SCHEMA public;
    CREATE SCHEMA hub AUTHORIZATION fleetfrog_hub;
    CREATE SCHEMA runner AUTHORIZATION fleetfrog_runner;
    REVOKE ALL ON SCHEMA hub FROM PUBLIC, fleetfrog_runner;'
  check_database
}

dump_database() {
  docker exec "$(postgres_task)" pg_dump -U postgres -Fc fleetfrog > "$1" 2>/dev/null ||
    fail "Postgres backup failed. Keep the source offline and check free space."
}

restore_database() {
  start_database "$1"
  docker exec -i "$(postgres_task)" pg_restore -U postgres --single-transaction -d fleetfrog < "$2" 2>/dev/null ||
    fail "Postgres restore failed. Check the archive and Postgres version."
  check_database
}
