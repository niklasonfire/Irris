FROM alpine:3.23
RUN apk add --no-cache iptables
# This container owns only its own network namespace. The job joins it
# without capabilities, after the firewall has been installed.
COPY network.sh /network.sh
ENTRYPOINT ["/bin/sh", "/network.sh"]
