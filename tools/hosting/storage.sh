set -euo pipefail
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
fail() {
  echo "$1" >&2
  exit 1
}

source tools/hosting/postgres.sh

state=${FLEETFROG_STATE:?Set FLEETFROG_STATE to a private installation directory}
[[ $state = /* && $(realpath -m "$state")/ != "$PWD/"* ]] || fail "Choose an absolute state path outside the checkout."
[[ -z ${DOCKER_CONTEXT:-} && ${DOCKER_HOST:-} == unix:///* && -S ${DOCKER_HOST#unix://} ]] ||
  fail "Unset DOCKER_CONTEXT and select a dedicated Docker socket with DOCKER_HOST."
[[ $(realpath "${DOCKER_HOST#unix://}") != /run/docker.sock ]] || fail "Select a dedicated Docker daemon."
[[ $(docker info --format '{{.Swarm.ControlAvailable}} {{.Swarm.Nodes}}') == 'true 1' ]] ||
  fail "Select a private single-node Swarm manager."
manager=$(docker info --format '{{.Swarm.NodeID}}')
[[ -n $manager ]] || fail "Cannot identify the Swarm manager."

fresh_installation() {
  local existing
  existing=$(docker service ls -q && docker volume ls -q && docker ps -aq && docker secret ls -q)
  [[ -z $existing ]] || fail "Use an empty manager with no services, volumes, containers or secrets."
  mkdir -m 700 "$state"
  docker volume create fleetfrog-hub >/dev/null
  printf '%s\n' "$manager" > "$state/manager"
}

check_installation() {
  [[ -d $state && -O $state && $(stat -c %a "$state") == 700 ]] ||
    fail "Check the installation directory and set its permissions to 700."
  [[ -s $state/manager && $(cat "$state/manager") == "$manager" ]] ||
    fail "Select the manager recorded for this installation."
  check_database
  if [[ -e $state/quarantined ]]; then
    echo "Restored data is quarantined. Keep the hub and runner offline until access and deletions are reconciled."
  fi
}

backup_directory() {
  backup=${2:?Supply a private backup directory outside the checkout}
  [[ $backup = /* && $(realpath -m "$backup")/ != "$PWD/"* ]] ||
    fail "Choose an absolute backup path outside the checkout."
}

versions() {
  git rev-parse HEAD
  sha256sum pnpm-lock.yaml
}

checksums() {
  (cd "$backup" && sha256sum timestamp versions postgres.tar database.dump identity.tar installation.tar)
}

backup_storage() {
  local running active image
  check_installation
  running=$(docker ps -q)
  active=$(docker service ls --format '{{.Name}} {{.Replicas}}' | grep -v ' 0/0$')
  [[ $running == "$(postgres_task)" && $active == 'postgres 1/1' ]] ||
    fail "Stop the hub and runner before backing up."
  image=$(docker inspect --format '{{.Image}}' "$running")
  mkdir -m 700 "$backup"
  date --utc --iso-8601=seconds > "$backup/timestamp"
  versions > "$backup/versions"
  docker image save "$image" > "$backup/postgres.tar"
  dump_database "$backup/database.dump"
  docker volume inspect fleetfrog-hub >/dev/null
  docker run --rm --network none -v fleetfrog-hub:/data:ro "$image" \
    tar -C /data --no-recursion -cf - . agent-tls agent-tls/certificate.pem agent-tls/private-key.pem > "$backup/identity.tar"
  tar -C "$state" -cf "$backup/installation.tar" hub runner alchemy/state alchemy/state.format.json
  checksums > "$backup/checksums"
  echo "Backup complete. Keep the directory private and the source offline during recovery."
}

restore_storage() {
  local loaded image
  [[ -s $backup/checksums ]] || fail "Select a complete backup."
  checksums | cmp -s "$backup/checksums" - || fail "The backup is incomplete or damaged."
  versions | cmp -s "$backup/versions" - || fail "Use the original checkout and lockfile."
  fresh_installation
  touch "$state/quarantined"
  tar -C "$state" -xf "$backup/installation.tar"
  loaded=$(docker image load -i "$backup/postgres.tar")
  image=${loaded#Loaded image ID: }
  [[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || fail "Docker did not load a single Postgres image."
  docker run --rm -i --network none -v fleetfrog-hub:/data "$image" \
    tar -C /data -xf - < "$backup/identity.tar"
  restore_database "$image" "$backup/database.dump"
  echo "Storage restored. Keep the hub and runner offline until access and deletions are reconciled."
}

case ${1:-} in
  backup)
    backup_directory "$@"
    backup_storage
    ;;
  restore)
    backup_directory "$@"
    restore_storage
    ;;
  prepare)
    if [[ -e $state ]]; then
      check_installation
    else
      image=$(docker image inspect postgres:17 --format '{{.Id}}') || fail "Load the Postgres 17 image first."
      fresh_installation
      create_database "$image"
    fi
    echo "Postgres is ready on the private network."
    ;;
  check)
    check_installation
    echo "Both roles connected to their own schemas."
    ;;
  *)
    fail "Choose prepare, check, backup or restore."
    ;;
esac
