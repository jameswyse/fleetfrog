set -euo pipefail
source tools/hosting/test-managers.sh
source tools/hosting/services.sh

earlier=$(realpath "${2:?Supply a checkout of the earlier version}")
[[ -s ${3:?Supply the earlier hub image archive} && -s ${4:?Supply the new hub image archive} ]] ||
  fail "Build both hub images first."

host() {
  (cd "$1" && bash tools/hosting/host.sh "${@:2}")
}

probe() {
  docker exec -i "$(task_id Hub)" node --input-type=module -e "$(cat "$1/tools/projects-cluster/probe.mjs")" "$2"
}

new_manager upgrade false
(unset DOCKER_HOST; docker save postgres:17 node:26.13.1-trixie-slim) | docker load
docker load -i "$3"
pnpm exec node --input-type=module -e "$(cat "$earlier/tools/projects-cluster/probe.mjs")" owner > "$work/owner"
host "$earlier" install < "$work/owner"
probe "$earlier" write < "$work/owner" > "$work/client"
probe "$earlier" checkpoint < "$work/client" > "$work/project.sha256"

docker load -i "$4"
host "$earlier" backup "$work/backup"
host "$PWD" upgrade
host "$PWD" check
probe "$PWD" checkpoint < "$work/client" | cmp "$work/project.sha256" -
probe "$PWD" verify < "$work/client"
probe "$PWD" rename < "$work/client"
echo "The project, its history and its receipt survived the upgrade from $(git -C "$earlier" rev-parse --short HEAD)."
