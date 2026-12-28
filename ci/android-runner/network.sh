#!/bin/sh
set -eu

# Docker's resolver lives on loopback on a user-defined network.
iptables -P OUTPUT DROP
iptables -A OUTPUT -o lo -j ACCEPT
for range in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 \
             172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3
do
  iptables -A OUTPUT -d "$range" -j REJECT
done
iptables -A OUTPUT -p tcp --dport 443 -j ACCEPT
test "$(cat /proc/sys/net/ipv6/conf/all/disable_ipv6)" = 1
touch /tmp/ready
exec sleep infinity
