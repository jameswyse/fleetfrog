set -euo pipefail
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
: "${DOCKER_HOST:?Select a disposable single-node Swarm manager}"
: "${ALCHEMY_DIR:?Use a private absolute path outside the repository}"
: "${BACKUP:?Use a fresh absolute path outside the repository}"
[[ -z ${DOCKER_CONTEXT:-} && $ALCHEMY_DIR = /* && $BACKUP = /* ]] || {
  echo "Unset DOCKER_CONTEXT and use absolute paths." >&2
  exit 1
}
[[ $(docker info --format '{{.Swarm.ControlAvailable}} {{.Swarm.Nodes}}') == 'true 1' ]] || {
  echo "Select a disposable single-node Swarm manager." >&2
  exit 1
}

manager=$(docker info --format '{{.Swarm.NodeID}}')
action=$1
if [[ $action == install && -f $ALCHEMY_DIR/manager ]]; then
  echo "Checking the recorded installation. This does not deploy new code."
  action=verify
fi

case "$action" in
  install|restore)
    services=$(docker service ls -q)
    volumes=$(docker volume ls -q)
    [[ -z $services && -z $volumes ]] || {
      echo "Use an empty disposable daemon." >&2
      exit 1
    }
    mkdir -m 700 "$ALCHEMY_DIR"
    ln -s /dev/null "$ALCHEMY_DIR/log"
    printf '%s\n' "$manager" > "$ALCHEMY_DIR/manager"
    ;;
  *)
    [[ "$manager" == "$(cat "$ALCHEMY_DIR/manager")" ]] || {
      echo "Wrong Swarm manager for this state." >&2
      exit 1
    }
    ;;
esac

service_name() {
  docker service ls --filter label=alchemy::stack=FleetFrogProjects --filter label=alchemy::stage=test --filter "label=alchemy::id=$1" --format '{{.Name}}'
}

task_id() {
  docker ps -q --filter "label=com.docker.swarm.service.name=$(service_name "$1")"
}

hub_volume() {
  docker volume ls -q --filter label=alchemy::stack=FleetFrogProjects --filter label=alchemy::stage=test --filter label=alchemy::id=HubData
}

deploy() {
  pnpm --dir apps/hub exec alchemy deploy src/projects/alchemy.run.ts --stage test --no-input --yes "$@" > /dev/null 2>&1 || {
    echo "Alchemy deployment failed during $action. Check the private manager and service status." >&2
    exit 1
  }
}

probe() {
  docker exec -i "$(task_id Hub)" node --input-type=module -e "$(cat tools/projects-cluster/probe.mjs)" "$1"
}

case "$action" in
  install)
    FLEETFROG_BOOTSTRAP=true deploy --exclude RunnerPool
    probe setup </dev/null > "$ALCHEMY_DIR/password"
    FLEETFROG_BOOTSTRAP=false deploy
    probe write < "$ALCHEMY_DIR/password" > "$ALCHEMY_DIR/client"
    probe verify < "$ALCHEMY_DIR/client"
    ;;
  restart)
    docker kill --signal KILL "$(task_id RunnerPool)"
    timeout_at=$((SECONDS + 120))
    until [[ -n $(task_id RunnerPool) ]]; do
      (( SECONDS < timeout_at )) || exit 1
      sleep 1
    done
    ;;
  verify)
    [[ -s "$ALCHEMY_DIR/client" ]] || {
      echo "Incomplete installation. Start again on an empty disposable daemon." >&2
      exit 1
    }
    probe verify < "$ALCHEMY_DIR/client"
    ;;
  backup)
    mkdir -m 700 "$BACKUP"
    probe checkpoint < "$ALCHEMY_DIR/client" > "$BACKUP/project.sha256"
    docker service scale --detach=false "$(service_name Hub)=0"
    docker service scale --detach=false "$(service_name RunnerPool)=0"
    timeout_at=$((SECONDS + 60))
    while [[ -n $(task_id Hub) || -n $(task_id RunnerPool) ]]; do
      (( SECONDS < timeout_at )) || exit 1
      sleep 1
    done
    docker exec "$(task_id ProjectsPostgres)" pg_dump -U postgres -Fc cluster > "$BACKUP/projects.dump"
    docker run --rm --network none -v "$(hub_volume):/data:ro" postgres:17-alpine tar -C /data -cf - . > "$BACKUP/hub.tar"
    cp -R "$ALCHEMY_DIR/state" "$ALCHEMY_DIR/state.format.json" "$ALCHEMY_DIR/client" "$BACKUP/"
    (cd "$BACKUP" && sha256sum hub.tar projects.dump project.sha256 client state.format.json state/*/*/*.json > checksums)
    ;;
  restore)
    (cd "$BACKUP" && sha256sum --check --quiet checksums)
    cp -R "$BACKUP/state" "$BACKUP/state.format.json" "$BACKUP/client" "$ALCHEMY_DIR/"
    deploy --force --include ProjectsPostgres --include HubData
    docker run --rm -i --network none -v "$(hub_volume):/data" postgres:17-alpine tar -C /data -xf - < "$BACKUP/hub.tar"
    docker exec -i "$(task_id ProjectsPostgres)" pg_restore -U postgres -d cluster --exit-on-error < "$BACKUP/projects.dump"
    FLEETFROG_BOOTSTRAP=false deploy --force
    probe checkpoint < "$ALCHEMY_DIR/client" | cmp "$BACKUP/project.sha256" -
    probe verify < "$ALCHEMY_DIR/client"
    ;;
  *)
    echo "Choose install, restart, verify, backup or restore." >&2
    exit 1
    ;;
esac
