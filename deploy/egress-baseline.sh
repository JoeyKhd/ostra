#!/bin/sh
# The egress baseline for a docker pool host (ADR 0029, ADR 0031, ADR 0060, F-116): one box's
# sidecar can't reach private ranges, the metadata address, another box or the host itself, except
# the ostra server's address on its TCP port and the addresses an admin allows (OSTRA_EGRESS_ALLOW,
# on every port). Nothing on the boxes' own networks reaches the host either, over IPv4 or IPv6,
# and a snapshot build, which runs on Docker's default bridge, gets the sidecars' rules without the
# server's accept. Run as root on the pool host after Docker starts, and again after every reboot
# (the rules aren't saved): the runner refuses boxes until it finds them in place.
#
#   sudo ./deploy/egress-baseline.sh <egress subnet> <ostra server address> <ostra server port> [allowed address...]
#   sudo EGRESS_SUBNET_V6=fd00:ab::/64 ./deploy/egress-baseline.sh 172.30.0.0/16 172.17.0.1 8787
#   sudo OSTRA_BOX_SUBNET_POOL=10.200.0.0/20 ./deploy/egress-baseline.sh 172.30.0.0/16 172.17.0.1 8787
#   sudo BUILD_SUBNET=172.20.0.0/16 ./deploy/egress-baseline.sh 172.30.0.0/16 172.17.0.1 8787
#
# These are exactly the rules `egressRuleSet` in
# packages/adapters/adapter-executor-docker/src/egress.ts builds, from the baseline's one list
# (EGRESS_BLOCKED_V4 and EGRESS_BLOCKED_V6 in packages/adapter-sdk/src/executor/egress-baseline.ts);
# its test runs this script and checks every rule. A rule rejects rather than drops, so a probe sees
# a block at once. A host whose DNS resolver is in a private range lists it as an allowed address.
# The agent's containers have no route out: their box network is `internal`. Docker enforces that
# on forwarded traffic only, and the box network's gateway is the host's own address, so one rule
# closes the host to every box network: an INPUT reject of the runner's subnet pool
# (OSTRA_BOX_SUBNET_POOL, the runner's setting, 10.89.0.0/16 when unset; give it the same value).
# Over IPv6, where a container still has a link-local address, the host is closed by interface:
# every box network's bridge is named ostrabox<its /24 in hex>, and docker0 is closed the same way
# unless BUILD_SUBNET_V6 names its IPv6 subnet. BUILD_SUBNET is docker0's IPv4 subnet, Docker's
# 172.17.0.0/16 unless the daemon's "bip" moved it (`docker network inspect bridge` shows it).
set -eu

subnet="${1:?the egress network's subnet, such as 172.30.0.0/16}"
server="${2:?the ostra server's address, as the boxes reach it}"
port="${3:?the ostra server's port there, such as 8787}"
shift 3
subnet6="${EGRESS_SUBNET_V6:-}"
# Keep the default equal to DEFAULT_BOX_SUBNET_POOL in packages/protocol/src/runner/config.ts (the test checks it).
pool="${OSTRA_BOX_SUBNET_POOL:-10.89.0.0/16}"
# Keep these equal to DEFAULT_BUILD_SUBNET, BUILD_BRIDGE and BOX_BRIDGE_PREFIX in egress.ts (the test checks them).
build="${BUILD_SUBNET:-172.17.0.0/16}"
build6="${BUILD_SUBNET_V6:-}"
build_bridge=docker0
box_bridges=ostrabox+

# The pool: an IPv4 network of /8 to /24, such as 10.89.0.0/16, nothing else. Checked before any
# rule goes in, so a wrong one leaves the host as it was.
pool_is_network() {
  case "$1" in
    *[!0-9./]* | */*/* | *.*.*.*.*) return 1 ;;
    [0-9]*.[0-9]*.[0-9]*.[0-9]*/[0-9]*) ;;
    *) return 1 ;;
  esac
  bits="${1#*/}"
  [ "${#bits}" -le 2 ] && [ "$bits" -ge 8 ] && [ "$bits" -le 24 ] || return 1
  rest="${1%/*}."
  while [ -n "$rest" ]; do
    octet="${rest%%.*}"
    rest="${rest#*.}"
    [ "${#octet}" -le 3 ] && [ "$octet" -le 255 ] || return 1
  done
}
if ! pool_is_network "$pool"; then
  echo "not an IPv4 network of /8 to /24: $pool" >&2
  exit 64
fi

# The server's port: a number from 1 to 65535, nothing else.
case "$port" in
  '' | *[!0-9]* | 0*) echo "not a port: $port" >&2; exit 64 ;;
esac
if [ "$port" -gt 65535 ]; then
  echo "not a port: $port" >&2
  exit 64
fi

# The baseline's one list: keep it equal to egress-baseline.ts (the test checks it).
# 168.63.129.16 is Azure's WireServer; the 64:ff9b:: ranges are the IPv4 ones under NAT64's prefix.
blocked_v4="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8 192.0.0.0/24 198.18.0.0/15 224.0.0.0/4 0.0.0.0/8 168.63.129.16/32"
blocked_v6="fc00::/7 fe80::/10 ::1/128 ff00::/8 ::/128 64:ff9b::a00:0/104 64:ff9b::ac10:0/108 64:ff9b::c0a8:0/112 64:ff9b::a9fe:0/112 64:ff9b::6440:0/106 64:ff9b::7f00:0/104 64:ff9b::c000:0/120 64:ff9b::c612:0/111 64:ff9b::e000:0/100 64:ff9b::0:0/104 64:ff9b::a83f:8110/128"

# An address or a CIDR, nothing else: each becomes one argument, never a shell word of its own.
for address in "$subnet" "$server" "$build" "$@" ${subnet6:+"$subnet6"} ${build6:+"$build6"}; do
  case "$address" in
    '' | *[!0-9A-Fa-f.:/]*) echo "not an address: $address" >&2; exit 64 ;;
  esac
done

cidr() {
  case "$1" in
    */*) echo "$1" ;;
    *:*) echo "$1/128" ;;
    *) echo "$1/32" ;;
  esac
}

case "$server" in
  *:*) server_program=ip6tables ;;
  *) server_program=iptables ;;
esac
server_cidr="$(cidr "$server")"

accepts_v4=""
accepts_v6=""
for address in "$@"; do
  case "$address" in
    *:*) accepts_v6="$accepts_v6 $(cidr "$address")" ;;
    *) accepts_v4="$accepts_v4 $(cidr "$address")" ;;
  esac
done

# Each chain's next position, per program: every rule goes in after the ones before it, ahead of
# what Docker and the host keep after them.
forward_at=1
input_at=1
starts() {
  program="$1"
  forward_at=1
  input_at=1
}
insert() {
  chain="$1"
  shift
  if [ "$chain" = DOCKER-USER ]; then
    "$program" -I DOCKER-USER "$forward_at" "$@"
    forward_at=$((forward_at + 1))
  else
    "$program" -I INPUT "$input_at" "$@"
    input_at=$((input_at + 1))
  fi
}

# A subnet's accepts in one chain: the server's address on its TCP port (when with_server is yes
# and the server is of this family), then each allowed address on every port.
accept_rules() {
  chain="$1"
  if [ "$with_server" = yes ] && [ "$program" = "$server_program" ]; then
    insert "$chain" -s "$from" -d "$server_cidr" -p tcp --dport "$port" -j ACCEPT
  fi
  for address in $accepts; do
    insert "$chain" -s "$from" -d "$address" -j ACCEPT
  done
}

# One subnet: in DOCKER-USER the accepts, then a reject per range; in INPUT the accepts, then a
# reject of the rest from the subnet (the host itself, the network's gateway included).
subnet_rules() {
  from="$1" reject="$2" ranges="$3" accepts="$4" with_server="$5"
  accept_rules DOCKER-USER
  for range in $ranges; do
    insert DOCKER-USER -s "$from" -d "$range" -j REJECT --reject-with "$reject"
  done
  accept_rules INPUT
  insert INPUT -s "$from" -j REJECT --reject-with "$reject"
}

starts iptables
subnet_rules "$subnet" icmp-admin-prohibited "$blocked_v4" "$accepts_v4" yes
# The boxes' own networks: nothing from them to the host, its gateway on each box network included,
# and no accept (the sidecar reaches the server from the egress network). Only in INPUT: an agent's
# traffic to its sidecar and services crosses DOCKER-USER on their shared bridge (Docker turns on
# br_netfilter), and a reject there would cut it.
insert INPUT -s "$pool" -j REJECT --reject-with icmp-admin-prohibited
# Snapshot builds, on docker0: the sidecars' rules, without the server's accept.
subnet_rules "$build" icmp-admin-prohibited "$blocked_v4" "$accepts_v4" no

# IPv6, where the host has ip6tables (a kernel with IPv6 off has no IPv6 to reach it by).
if ip6tables -S INPUT >/dev/null 2>&1; then
  starts ip6tables
  if [ -n "$subnet6" ]; then
    subnet_rules "$subnet6" icmp6-adm-prohibited "$blocked_v6" "$accepts_v6" yes
  fi
  insert INPUT -i "$box_bridges" -j REJECT --reject-with icmp6-adm-prohibited
  if [ -n "$build6" ]; then
    subnet_rules "$build6" icmp6-adm-prohibited "$blocked_v6" "$accepts_v6" no
  else
    insert INPUT -i "$build_bridge" -j REJECT --reject-with icmp6-adm-prohibited
  fi
else
  echo "no ip6tables here: the IPv6 rules are skipped" >&2
fi
echo "egress baseline applied to $subnet${subnet6:+ and $subnet6}, the snapshot builds' $build${build6:+ and $build6}, and the host closed to $pool and every box bridge"
