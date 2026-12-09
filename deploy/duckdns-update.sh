#!/bin/sh
# cron (installed by deploy/install.sh): every 10 min. Token kept in /etc/duckdns.token, mode 600.
# Updates BOTH free domains to this server's current public IP.
curl -fsS "https://www.duckdns.org/update?domains=${DUCKDNS_DOMAINS:-techaihub,workfromhomejobai}&token=$(cat /etc/duckdns.token)&ip=" | grep -q OK
