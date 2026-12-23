set -euo pipefail
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
work=${1:?Choose a new private absolute directory for the drill}
[[ $work = /* && $(realpath -m "$work")/ != "$PWD/"* && -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} ]]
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
  local state="$work/$1"
  export FLEETFROG_STATE="$state/installation"
  mkdir "$state"
  id=$(docker run -d --rm --network none --privileged \
    --mount "type=bind,src=$state,dst=/private" --mount "type=bind,src=$state,dst=$state" --entrypoint sh \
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
