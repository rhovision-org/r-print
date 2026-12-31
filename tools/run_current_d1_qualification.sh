#!/usr/bin/env bash
# CI-only: the entire app campaign and a dedicated Docker daemon share a fresh
# network namespace. Unlike an ordinary Docker bridge on the runner, there is
# no outer network interface, default route, or connection to public testnets.
set -euo pipefail

route_guard() {
  test -z "$(ip route show default)"
  test -z "$(ip -6 route show default)"
}

if [[ "$1" == daemon || "$1" == ordinary-daemon ]]; then
  phase=suite
  if [[ "$1" == ordinary-daemon ]]; then phase=ordinary-suite; fi
  shift
  workspace="$1"; scratch="$2"; uid="$3"; gid="$4"; user_home="$5"; user_path="$6"; shift 6
  test "$EUID" = 0
  # The caller must enter a genuinely fresh network namespace; fail closed.
  test "$(ip -o link show | wc -l)" = 1
  ip link set lo up
  route_guard
  mkdir -p "$scratch/docker"
  socket="$scratch/docker.sock"
  test ! -e "$socket"
  export DOCKER_HOST="unix://$socket"
  dockerd --host="$DOCKER_HOST" --data-root="$scratch/docker" \
    --exec-root="$scratch/docker-exec" --pidfile="$scratch/dockerd.pid" \
    --storage-driver=vfs --bridge=none --group="$gid" \
    > "$workspace/qualification/daemon.log" 2>&1 &
  daemon_pid=$!
  trap 'kill "$daemon_pid" 2>/dev/null || true; wait "$daemon_pid" 2>/dev/null || true' EXIT
  for _ in $(seq 1 60); do
    if docker info >/dev/null 2>&1; then break; fi
    kill -0 "$daemon_pid" || exit 1
    sleep 1
  done
  test "$(docker info --format '{{.DockerRootDir}}')" = "$scratch/docker"
  route_guard
  docker load --input "$scratch/rnode-image.tar"
  # No credentials or network proxies enter the suite environment.
  setpriv --reuid="$uid" --regid="$gid" --clear-groups env -i \
    PATH="$user_path" HOME="$user_home" DOCKER_HOST="$DOCKER_HOST" \
    RPRINT_WORKSPACE="$workspace" RPRINT_DOCKER_ROOT="$scratch/docker" \
    CARGO_NET_OFFLINE=true npm_config_offline=true \
    bash "$workspace/tools/run_current_d1_qualification.sh" "$phase"
  route_guard
  exit 0
fi

[[ "$1" == suite || "$1" == ordinary-suite ]]
test "$EUID" != 0
cd "$RPRINT_WORKSPACE"
route_guard
test "$(docker info --format '{{.DockerRootDir}}')" = "$RPRINT_DOCKER_ROOT"
export RNODE_IMAGE=rnode:d1-qualification
export RCASH_DIR="$PWD/rholo" RHOLO_DIR="$PWD/rnode-rust" SIBLINGS_DIR="$PWD/siblings"
export RPRINT_NODE=http://127.0.0.1:40403 RPRINT_ADMIN=http://127.0.0.1:40405
export RPRINT_SHARD=/root RPRINT_SIBLINGS=1
# Always retain diagnostics from this daemon only; keys are disposable fixtures.
trap 'docker logs devnet-bootstrap > qualification/node.log 2>&1 || true; make down >/dev/null 2>&1 || true' EXIT
test "$(docker run --rm --network none --entrypoint sha256sum "$RNODE_IMAGE" /usr/local/bin/rnode | cut -d" " -f1)" = 7c11b0bc8115936120c70489d4bfc0d4f319d0c776ed5e4616335a42016e848c
docker run --rm --network none "$RNODE_IMAGE" --version | tee qualification/runtime-version.txt
grep -F '54bcb4c041f63dd7fbd5042de56acbf610bf3f8d' qualification/runtime-version.txt
make devnet-up NODE="$RPRINT_NODE"
route_guard
test "$(docker exec devnet-bootstrap sha256sum /usr/local/bin/rnode | cut -d" " -f1)" = 7c11b0bc8115936120c70489d4bfc0d4f319d0c776ed5e4616335a42016e848c
# This identity comes from the freshly constructed local, isolated synthetic
# chain, not an arbitrary remote endpoint. Bind it once before signing.
curl -fsS "$RPRINT_NODE/api/v1/status" > qualification/fixture-status.json
curl -fsS "$RPRINT_NODE/api/v1/shards" > qualification/fixture-shards.json
RPRINT_NETWORK=$(jq -er '.networkId | select(type == "string" and length > 0)' qualification/fixture-status.json)
RPRINT_GENESIS_HASH=$(jq -er '[.shards[] | select(.shardId=="/root") | .genesisHash] | select(length==1) | .[0] | select(test("^[0-9a-fA-F]{64}$"))' qualification/fixture-shards.json)
jq -e '.shardId=="/root" and .devMode==true and .peers==0' qualification/fixture-status.json
curl -fsS "$RPRINT_NODE/api/blocks/0/0" > qualification/fixture-genesis.json
jq -e --arg hash "$RPRINT_GENESIS_HASH" '[.[] | select(.blockNumber==0) | .blockHash] == [$hash]' qualification/fixture-genesis.json
export RPRINT_NETWORK RPRINT_GENESIS_HASH
jq -n --arg network "$RPRINT_NETWORK" --arg genesis "$RPRINT_GENESIS_HASH" \
  '{networkId:$network,shardId:"/root",genesisHash:$genesis,isolated:true}' > qualification/fixture-identity.json
make rcash-keys
make rcash-bootstrap NODE="$RPRINT_NODE"
make keys
make siblings-install NODE="$RPRINT_NODE"
make install-with-siblings NODE="$RPRINT_NODE"
check_clients_and_suites() {
  make client-live NODE="$RPRINT_NODE" RPRINT_SIBLINGS=1
  make cli-live NODE="$RPRINT_NODE" RPRINT_SIBLINGS=1
  make web-e2e-live NODE="$RPRINT_NODE"
  route_guard
  curl -fsS "$RPRINT_NODE/api/v1/status" > qualification/terminal-status.json
  curl -fsS "$RPRINT_NODE/api/v1/shards" > qualification/terminal-shards.json
  jq -e --arg network "$RPRINT_NETWORK" '.networkId==$network and .shardId=="/root" and .devMode==true and .peers==0' qualification/terminal-status.json
  jq -e --arg genesis "$RPRINT_GENESIS_HASH" '[.shards[] | select(.shardId=="/root") | .genesisHash] == [$genesis]' qualification/terminal-shards.json
  jq -e '(.results|length)==19 and all(.results[];.status=="pass")' deployments/suite-results.json
  jq -e '(.results|length)==2 and all(.results[];.status=="pass")' deployments/sibling-suite-results.json
  jq -e '.pass==true and (.deploys|length)==12 and all(.deploys[];.status=="finalized")' deployments/live-client-results.json
  jq -e '.pass==true and (.methods|length)==5 and (.steps|length)==9' deployments/cli-live-results.json
  jq -e '.pass==true and (.steps|length)==13 and .finalized==10 and .refused==1' deployments/browser-e2e-results.json
}

make unit-all
make sibling-suites-strict
if [[ "$1" == ordinary-suite ]]; then
  check_clients_and_suites
  printf '%s\n' '{"ordinary":true,"release_qualified":false}' > qualification/ordinary.json
  exit 0
fi
make redteam
make check-redteam-results
check_clients_and_suites
jq -e '.pass==true and (.results|length)==14' deployments/redteam-results.json
printf '{"completed":true}\n' > qualification/result.json
