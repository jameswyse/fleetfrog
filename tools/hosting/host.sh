set -euo pipefail
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
state=${FLEETFROG_STATE:?Choose a private installation directory}
runner_base=node:26.15.1-trixie-slim

source tools/hosting/services.sh
source tools/hosting/postgres.sh

fail() {
  echo "$1" >&2
  exit 1
}

storage() {
  bash tools/hosting/storage.sh "$@"
}

library_source() {
  if [[ -s $state/library ]]; then cat "$state/library"; else echo fleetfrog-library; fi
}

library_mount() {
  local source type=volume
  source=$(library_source)
  if [[ $source = /* ]]; then type=bind; else docker volume create "$source" >/dev/null; fi
  echo "type=$type,source=$source,target=$1"
}

move_library() {
  local folder=$1 from installation
  [[ $folder = /* && $folder != *[,:]* && -d $folder && $(realpath "$folder")/ != "$PWD/"* && $(realpath "$folder")/ != "$(realpath "$state")/"* ]] ||
    fail "Choose an existing absolute folder outside the checkout and installation directory, with no comma or colon in its path."
  folder=$(realpath "$folder")
  installation=$(admin -Atc 'SELECT installation FROM hub.library_storage WHERE claimed') ||
    fail "The Library's records couldn't be read. Nothing was changed."
  from=$(library_mount /library)
  docker run --rm --network none --user 1000:1000 --entrypoint sh \
    --mount "$from,readonly" --mount "type=bind,source=$folder,target=/to" "$(cat "$state/image")" -ec '
      installation=$1
      check=$(mktemp /to/.fleetfrog-check.XXXXXX)
      rm "$check"
      [ -z "$installation" ] || [ "$(cat /to/.fleetfrog-library)" = "$installation" ]
      if [ -n "$installation" ] && [ -e /library/.fleetfrog-library ]; then
        for copy in library to; do
          (cd "/$copy" && find items -type f -printf "%s %p\n") > "/tmp/$copy"
          LC_ALL=C sort -o "/tmp/$copy" "/tmp/$copy"
        done
        [ -z "$(LC_ALL=C comm -23 /tmp/library /tmp/to)" ]
      fi
    ' sh "$installation" >/dev/null 2>&1 ||
    fail "User 1000 must be able to write to $folder, and it must hold a complete copy of the current Library, including its hidden files. Nothing was changed."
  printf '%s\n' "$folder" > "$state/library.tmp"
  mv "$state/library.tmp" "$state/library"
  echo "The Library will use $folder from the next start. The earlier files were left in place."
}

start_library_empty() {
  hub_sql < apps/hub/sql/empty-library.sql >/dev/null 2>&1 || fail "The Library was not changed."
  echo "The next save will set up the Library's storage again. Earlier items keep their details without their files, and unfinished saves must start again."
}

lock_installation() {
  exec 9< "$state"
  flock -n 9 || fail "Another operation is in progress."
}

scale_apps() {
  timeout -k 10s 120s docker service scale --detach=false "$(service_name Hub)=$1" "$(service_name RunnerPool)=$1" >/dev/null ||
    fail "Swarm could not scale the hub and runner. Check their replica counts before continuing."
}

wait_for_hub() {
  local deadline=$((SECONDS + 60))
  until docker exec "$(task_id Hub)" node --input-type=module -e '
    const response = await fetch("http://127.0.0.1:7420/auth/session", { signal: AbortSignal.timeout(2000) });
    if (!response.ok) process.exit(1);
  ' >/dev/null 2>&1; do
    (( SECONDS < deadline )) || fail "The hub did not answer on port 7420. Check the hub task."
    sleep 1
  done
}

check_identity() {
  local resources="$state/alchemy/state/FleetFrogProjects/v1"
  [[ -s $resources/RunnerGatewayToken.json && -s $resources/Hub.json && -s $resources/RunnerPool.json && -s $state/alchemy/state.format.json ]] ||
    fail "Restore the original Alchemy state, including the runner gateway credential."
  docker volume inspect fleetfrog-hub >/dev/null
  docker run --rm --network none -v fleetfrog-hub:/data:ro "$(docker inspect "$(postgres_task)" --format '{{.Image}}')" \
    sh -ec 'test -s /data/agent-tls/certificate.pem && test -s /data/agent-tls/private-key.pem' ||
    fail "Restore the original agent certificate and key before starting the hub."
}

deploy() (
  local password
  export FLEETFROG_MODE="$1"
  shift
  export FLEETFROG_IMAGE FLEETFROG_LIBRARY
  FLEETFROG_IMAGE=$(cat "$state/image")
  library_mount /library >/dev/null
  FLEETFROG_LIBRARY=$(library_source)
  docker image inspect "$FLEETFROG_IMAGE" >/dev/null
  : > "$state/backup"
  password=$(cat "$state/hub")
  export FLEETFROG_DATABASE_URL="postgresql://fleetfrog_hub:$password@postgres:5432/fleetfrog"
  export ALCHEMY_DIR="$state/alchemy" ALCHEMY_HOME="$state/home"
  unset ALCHEMY_LOG_FD DOCKER_BIN BUILDX_BUILDER
  mkdir -p "$ALCHEMY_DIR" "$ALCHEMY_HOME"
  for log in "$ALCHEMY_DIR/log" "$ALCHEMY_HOME/logs"; do
    [[ -L $log ]] || ln -s /dev/null "$log"
    [[ $(readlink "$log") == /dev/null ]] || fail "Use a fresh private Alchemy directory."
  done
  password=$(cat "$state/runner")
  export CLUSTER_DATABASE_URL="postgresql://fleetfrog_runner:$password@postgres:5432/fleetfrog"
  timeout -k 15s 10m pnpm --dir apps/hub exec alchemy deploy src/projects/alchemy.run.ts --stage v1 --no-input --yes "$@" >/dev/null 2>&1 ||
    fail "Alchemy deployment failed or timed out. Check the private manager, images and service status."
  if [[ $FLEETFROG_MODE != bootstrap ]]; then
    scale_apps 1
  fi
  wait_for_hub
)

install() {
  local image owner
  image=$(docker image inspect fleetfrog-hub:v1 --format '{{.Id}}' 2>/dev/null) ||
    fail "Build the fleetfrog-hub:v1 image before installing."
  owner=$(pnpm --dir apps/hub exec node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { Schema } from "effect";
    import { MethodChange } from "@fleetfrog/protocol/dashboard/auth";
    const input = JSON.parse(readFileSync(0, "utf8"));
    const change = Schema.decodeUnknownSync(MethodChange.cases.EnablePasswords)({ ...input, _tag: "EnablePasswords" });
    process.stdout.write(JSON.stringify(change));
  ' 2>/dev/null) || fail "Check the owner email, display name and password in the private sign-in file."
  storage prepare </dev/null
  lock_installation
  printf '%s\n' "$image" > "$state/image"
  deploy bootstrap --exclude RunnerPool </dev/null
  docker exec -i "$(task_id Hub)" node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const response = await fetch("http://127.0.0.1:7420/auth/methods", {
      method: "POST", headers: { "content-type": "application/json" },
      body: readFileSync(0, "utf8"),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok || (await response.json())._tag !== "SignedIn") process.exit(1);
  ' <<< "$owner" >/dev/null 2>&1 || fail "Owner setup failed. Check the private sign-in file and retry on an empty manager."
  deploy private
  check_identity
  git rev-parse HEAD > "$state/installed"
}

upgrade() {
  [[ -s $state/backup && -z $(task_id Hub) && -z $(task_id RunnerPool) ]] ||
    fail "Take a stopped backup with the installed version before upgrading."
  docker image inspect "$runner_base" >/dev/null 2>&1 ||
    fail "Load $runner_base into this manager, then upgrade again. Nothing was changed."
  docker image inspect fleetfrog-hub:v1 --format '{{.Id}}' > "$state/next-image"
  : > "$state/installed"
  mv "$state/next-image" "$state/image"
  deploy private --force
  git rev-parse HEAD > "$state/installed"
}

stop_apps() {
  local deadline
  scale_apps 0
  deadline=$((SECONDS + 90))
  while [[ -n $(task_id Hub) || -n $(task_id RunnerPool) ]]; do
    (( SECONDS < deadline )) || fail "The hub and runner did not stop."
    sleep 1
  done
}

hub_sql() {
  PGPASSWORD=$(cat "$state/hub") docker exec -i -e PGPASSWORD "$(postgres_task)" \
    psql -Xw -v ON_ERROR_STOP=1 -h postgres -U fleetfrog_hub -d fleetfrog
}

manifest() {
  (cd "$backup" && sha256sum storage/checksums hub.tar runner.tar)
}

abandon_backup() {
  rm -rf -- "$backup" "$state/backup" || true
  if [[ $replicas != 0 ]]; then
    scale_apps 1
    wait_for_hub
    echo "The hub and runner are running again." >&2
  fi
  echo "The backup failed. Nothing usable was saved to $backup." >&2
}

check_space() {
  local size sizes available needed=$((1 << 30))
  sizes=$(docker image inspect "$@" --format '{{.Size}}' && admin -Atc "SELECT pg_database_size('fleetfrog')")
  for size in $sizes; do
    needed=$((needed + size))
  done
  available=$(df --output=avail -B1 "$(dirname "$backup")" | tail -n 1)
  (( available > needed )) ||
    fail "The backup needs $(numfmt --to=iec "$needed") free and $(dirname "$backup") has $(numfmt --to=iec "$available"). Nothing was stopped."
}

backup_apps() {
  local hub runner
  [[ $backup = /* && $(realpath -m "$backup")/ != "$PWD/"* ]] ||
    fail "Choose a fresh absolute backup path outside the checkout."
  hub=$(cat "$state/image")
  runner=$(docker service inspect "$(service_name RunnerPool)" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')
  replicas=$(docker service inspect "$(service_name Hub)" --format '{{.Spec.Mode.Replicated.Replicas}}')
  check_space "$hub" "$runner" "$runner_base" "$(docker inspect "$(postgres_task)" --format '{{.Image}}')"
  mkdir -m 700 "$backup"
  trap abandon_backup EXIT
  docker image save "$hub" > "$backup/hub.tar"
  docker image save "$runner" "$runner_base" > "$backup/runner.tar"
  stop_apps
  storage backup "$backup/storage"
  manifest > "$backup/checksums"
  cp "$backup/checksums" "$state/backup"
  trap - EXIT
  echo "Application backup complete. Keep the source offline until you choose which installation to start."
}

restore_apps() {
  manifest | cmp -s "$backup/checksums" - || fail "Choose a complete, undamaged application backup."
  storage restore "$backup/storage"
  load_image "$backup/hub.tar" > "$state/image"
  docker image load -i "$backup/runner.tar" >/dev/null
  hub_sql < apps/hub/sql/quarantine.sql > "$state/access.tmp" 2>/dev/null ||
    fail "Quarantine failed. Keep this manager offline and retry on a fresh one."
  hub_sql < apps/hub/sql/restored-library.sql >/dev/null 2>&1 ||
    fail "The Library couldn't be prepared. Keep this manager offline and retry on a fresh one."
  mv "$state/access.tmp" "$state/access"
  echo "Review the private access report and newer removal records. The applications are offline."
}

approve() {
  [[ -s $state/quarantined && -s $state/access && $(docker service ls --format '{{.Name}}') == postgres ]] ||
    fail "Approval requires a quarantined restore with only Postgres running."
  [[ $(cat "$state/quarantined") == "$(git rev-parse HEAD)" ]] || fail "Use the original checkout for approval."
  bash tools/hosting/reconcile.sh "$@" | hub_sql > "$state/removals" 2>/dev/null ||
    fail "Check the retained machine IDs and purge receipts. Leave the restored applications offline."
  mv "$state/quarantined" "$state/installed"
  echo "Access review recorded. Check \$FLEETFROG_STATE/removals privately before starting the applications."
}

case ${1:-} in
  restore)
    backup=${2:?Choose an application backup}
    restore_apps
    exit
    ;;
  install)
    if [[ ! -e $state ]]; then
      install
      exit
    fi
    ;;
esac

if [[ ${1:-} == stop ]]; then storage manager; else storage check; fi
lock_installation
case ${1:-} in
  approve) approve "${@:2}" ;;
  stop) stop_apps ;;
  check)
    docker service ls --format '{{.Name}} {{.Replicas}}'
    docker service ls -q | xargs docker service inspect --format '{{.Spec.Name}} {{json .Endpoint.Ports}}'
    check_identity
    ;;
  *)
    [[ -s $state/installed && ! -e $state/quarantined && -s $state/image ]] ||
      fail "Check the installation and complete any outstanding restore review first."
    check_identity
    [[ ${1:-} == upgrade || $(cat "$state/installed") == "$(git rev-parse HEAD)" ]] ||
      fail "Use the installed revision or upgrade after a stopped backup."
    case ${1:-} in
      install) echo "Already installed. Use check to inspect the services." ;;
      backup)
        backup=${2:?Choose an unused backup directory}
        backup_apps
        ;;
      upgrade) upgrade ;;
      library)
        [[ -z $(task_id Hub) && -z $(task_id RunnerPool) ]] || fail "Stop the hub and runner before changing the Library's storage."
        if [[ ${2:-} == empty ]]; then
          start_library_empty
        else
          move_library "${2:?Choose a folder for the Library, or empty}"
        fi
        ;;
      start) deploy private --force ;;
      publish)
        [[ -n $(task_id Hub) && -n $(task_id RunnerPool) ]] || fail "Start privately before publishing."
        deploy publish
        ;;
      *) fail "Choose install, check, backup, restore, approve, stop, start, upgrade, library or publish." ;;
    esac
    ;;
esac
