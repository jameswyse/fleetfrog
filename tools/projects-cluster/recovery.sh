set -euo pipefail
source tools/hosting/test-managers.sh

archive=${2:?Supply the hub image archive}
[[ -s $archive ]] || fail "Build the hub image archive first."

load_images() {
  (unset DOCKER_HOST; docker save node:26.13.1-trixie-slim) | docker load
  docker load -i "$archive"
  FLEETFROG_IMAGE=$(docker image inspect fleetfrog-hub:projects --format '{{.Id}}')
  export FLEETFROG_IMAGE
}

service_name() {
  docker service ls --filter label=alchemy::stack=FleetFrogProjects --filter label=alchemy::stage=test --filter "label=alchemy::id=$1" --format '{{.Name}}'
}

task_id() {
  docker ps -q --filter "label=com.docker.swarm.service.name=$(service_name "$1")"
}

deploy() (
  local password deadline
  bash tools/hosting/storage.sh check
  export ALCHEMY_DIR="$FLEETFROG_STATE/alchemy" ALCHEMY_HOME="$FLEETFROG_STATE/home"
  unset ALCHEMY_LOG_FD DOCKER_BIN BUILDX_BUILDER
  mkdir -p "$ALCHEMY_DIR" "$ALCHEMY_HOME"
  for log in "$ALCHEMY_DIR/log" "$ALCHEMY_HOME/logs"; do
    [[ -L $log ]] || ln -s /dev/null "$log"
    [[ $(readlink "$log") == /dev/null ]] || fail "Use a fresh private Alchemy directory."
  done
  password=$(cat "$FLEETFROG_STATE/runner")
  export CLUSTER_DATABASE_URL="postgresql://fleetfrog_runner:$password@postgres:5432/fleetfrog"
  pnpm --dir apps/hub exec alchemy deploy src/projects/alchemy.run.ts --stage test --no-input --yes "$@" >/dev/null 2>&1 ||
    fail "Alchemy deployment failed. Check the private manager, images and service status."
  deadline=$((SECONDS + 60))
  until docker exec "$(task_id Hub)" node --input-type=module -e '
    const response = await fetch("http://127.0.0.1:7420/auth/session", { signal: AbortSignal.timeout(2000) });
    if (!response.ok) process.exit(1);
  ' >/dev/null 2>&1; do
    (( SECONDS < deadline )) || fail "The hub did not answer on port 7420. Check the hub task."
    sleep 1
  done
)

probe() {
  docker exec -i "$(task_id Hub)" node --input-type=module -e "$(cat tools/projects-cluster/probe.mjs)" "$1"
}

setup() {
  if [[ ! -e $FLEETFROG_STATE ]]; then
    bash tools/hosting/storage.sh prepare
    FLEETFROG_BOOTSTRAP=true deploy --exclude RunnerPool
    probe setup </dev/null > "$work/password"
  fi
  FLEETFROG_BOOTSTRAP=false deploy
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
}

new_manager source false
(unset DOCKER_HOST; docker save postgres:17) | docker load
load_images
setup
probe write < "$work/password" > "$work/client"
probe checkpoint < "$work/client" > "$work/project.sha256"
identity > "$work/identity"
setup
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
docker service scale --detach=false "$(service_name Hub)=0" "$(service_name RunnerPool)=0" >/dev/null
deadline=$((SECONDS + 90))
while [[ -n $(task_id Hub) || -n $(task_id RunnerPool) ]]; do
  (( SECONDS < deadline )) || fail "The hub and runner did not stop."
  sleep 1
done
bash tools/hosting/storage.sh backup "$work/backup"
docker run --rm --network none -v fleetfrog-hub:/data:ro postgres:17 \
  sh -ec 'cd /data && tar -cf - fleetfrog.db*' > "$work/prototype.tar"

new_manager restored false
load_images
bash tools/hosting/storage.sh restore "$work/backup"
docker run --rm -i --network none -v fleetfrog-hub:/data "$(docker inspect "$(postgres_task)" --format '{{.Image}}')" \
  tar -C /data -xf - < "$work/prototype.tar"
FLEETFROG_BOOTSTRAP=false deploy --force
verify
