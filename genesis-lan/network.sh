#!/usr/bin/env bash
# Disposable Linux CI runner only. Each provider has its own network stack.
set -euo pipefail
cd "$(dirname "$0")"
export NODE_PATH="$PWD/../genesis-ram/node_modules"
bridge=genesisbr
created=()
ports=()
cleanup(){
  for port in "${ports[@]}"; do
    sudo ip link del "$port" || true
  done
  for ns in "${created[@]}"; do
    sudo ip netns del "$ns" || true
  done
  sudo ip link del "$bridge" || true
}
sudo ip link add "$bridge" type bridge
trap cleanup EXIT
sudo ip addr add 10.203.91.1/24 dev "$bridge"
sudo ip link set "$bridge" up
for i in {1..7}; do
  ns="genpeer$i"
  sudo ip netns add "$ns"
  created+=("$ns")
  # Remove both ends explicitly on exit even if Chromium holds a namespace.
  sudo ip link add "gport$i" type veth peer name eth0 netns "$ns"
  ports+=("gport$i")
  sudo ip link set "gport$i" master "$bridge" up
  sudo ip -n "$ns" link set lo up
  sudo ip -n "$ns" addr add "10.203.91.$((i+1))/24" dev eth0
  sudo ip -n "$ns" link set eth0 up
  # Provide an on-link candidate for Chromium without a gateway.
  sudo ip -n "$ns" route add default dev eth0
done
# Let link-local address configuration settle before starting WebRTC.
sleep 4
node network.cjs "$@"
