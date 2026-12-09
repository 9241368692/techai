#!/bin/sh
# cron: */10 * * * * /opt/publishing-os/deploy/duckdns-update.sh  (token kept in /etc/duckdns.token, mode 600)
curl -fsS "https://www.duckdns.org/update?domains=techai&token=$(cat /etc/duckdns.token)&ip=" >/dev/null
