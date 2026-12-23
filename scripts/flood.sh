#!/bin/sh
# Run scripts/flood.ts against the relay of a folder, in a container with 512 MB: scripts/flood.sh [folder with the Dockerfile]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
name=relay-flood-$$
trap 'docker rm -f "$name" >/dev/null 2>&1; docker rmi -f "$name" >/dev/null' EXIT
docker build -q -t "$name" "${1:-$here}" >/dev/null
docker run -d --name "$name" -m 512m --memory-swap 512m --tmpfs /data:mode=1777,size=1200m \
  -e RELAY_PROXY_HOPS=1 -e RELAY_FREE_BYTES=1000000 "$name" >/dev/null
sleep 3
create() { docker exec "$name" node src/cli.ts create; }
# The two containers share one network, so the test needs no port of the host. Each has its own memory.
docker run --rm --network "container:$name" -v "$here:/relay:ro" node:24-slim node /relay/scripts/flood.ts http://127.0.0.1:8787 "$(create)" "$(create)" ||
  echo "THE FLOOD FAILED"
docker inspect -f 'killed for memory: {{.State.OOMKilled}}, running: {{.State.Running}}' "$name"
echo "highest memory of the container: $(($(docker exec "$name" cat /sys/fs/cgroup/memory.peak || echo 0) / 1048576)) MB, with the data of /data"
