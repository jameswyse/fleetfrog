load_image() {
  local loaded image
  loaded=$(docker image load -i "$1") || return 1
  image=${loaded#Loaded image ID: }
  [[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || fail "Docker did not load a single image from $1."
  echo "$image"
}

service_name() {
  docker service ls --filter label=alchemy::stack=FleetFrogProjects --filter label=alchemy::stage=v1 --filter "label=alchemy::id=$1" --format '{{.Name}}'
}

task_id() {
  docker ps -q --filter "label=com.docker.swarm.service.name=$(service_name "$1")"
}
