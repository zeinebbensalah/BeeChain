#!/bin/sh
# Starts one certificate authority with a random administrator password (no password in the code) and TLS.
set -e
umask 077
[ -s /ca/password ] || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > /ca/password
export FABRIC_CA_SERVER_HOME=/ca/server
[ -f /ca/server/ca-cert.pem ] || fabric-ca-server init -b "admin:$(cat /ca/password)"
exec fabric-ca-server start -b "admin:$(cat /ca/password)"
