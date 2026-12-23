#!/bin/sh
# Run scripts/flood.ts against the relay of a folder, in a container with 512 MB: scripts/flood.sh [folder with the Dockerfile]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
name=relay-flood-$$
trap 'docker rm -fv "$name" >/dev/null 2>&1; docker rmi -f "$name" >/dev/null' EXIT
docker build -q -t "$name" "${1:-$here}" >/dev/null
docker run -d --name "$name" -m 512m --memory-swap 512m --sysctl "net.ipv4.tcp_wmem=4096 65536 262144" \
  -e RELAY_PROXY_HOPS=1 -e RELAY_FREE_BYTES=1000000 "$name" >/dev/null
sleep 3
# What the process and the connections hold. The rest is the cache of files, which Linux gives back when it needs room.
docker exec -d "$name" sh -c 'while sleep 0.5; do awk "/^(anon|sock) /{s+=\$2} END{print int(s/1048576)}" /sys/fs/cgroup/memory.stat >>/tmp/memory; done'
create() { docker exec "$name" node src/cli.ts create; }
# The two containers share one network, so the test needs no port of the host. Each has its own memory.
docker run --rm --network "container:$name" -v "$here:/relay:ro" node:24-slim node /relay/scripts/flood.ts http://127.0.0.1:8787 "$(create)" "$(create)" ||
  echo "THE FLOOD FAILED"
docker inspect -f 'killed for memory: {{.State.OOMKilled}}, running: {{.State.Running}}' "$name"
echo "highest memory of the process and its connections: $(docker exec "$name" sort -n /tmp/memory | tail -1) MB"
