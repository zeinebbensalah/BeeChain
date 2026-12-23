#!/bin/sh
# Creates every identity (certificates) with the three Fabric CAs.
set -e
[ -f /net/enrolled ] && { echo "identities already created"; exit 0; }
CLI=fabric-ca-client

ou() { # tells Fabric how to recognise admins, peers, orderers and clients
  printf 'NodeOUs:\n  Enable: true\n' > "$1/config.yaml"
  for k in Client Peer Admin Orderer; do
    printf '  %sOUIdentifier:\n    Certificate: cacerts/ca.pem\n    OrganizationalUnitIdentifier: %s\n' "$k" "$(echo $k | tr A-Z a-z)" >> "$1/config.yaml"
  done
}
start_org() { # org
  O=$1; CA=ca-$O:7054; export FABRIC_CA_CLIENT_HOME=/net/$O/ca-admin
  n=0; until $CLI enroll -u http://admin:adminpw@$CA >/dev/null 2>&1; do n=$((n+1)); [ $n -lt 60 ] || { echo "CA $CA unreachable"; exit 1; }; sleep 1; done
  mkdir -p /net/$O/msp/cacerts /net/$O/msp/tlscacerts
  cp /net/$O/ca-admin/msp/cacerts/*.pem /net/$O/msp/cacerts/ca.pem
  cp /net/$O/msp/cacerts/ca.pem /net/$O/msp/tlscacerts/ca.pem
  ou /net/$O/msp
}
identity() { # name type [attributes]
  $CLI register --id.name $1 --id.secret pw --id.type $2 ${3:+--id.attrs "$3"} -u http://$CA >/dev/null 2>&1
  $CLI enroll -u http://$1:pw@$CA -M /net/$O/$1/msp >/dev/null 2>&1
  mv /net/$O/$1/msp/cacerts/*.pem /net/$O/$1/msp/cacerts/ca.pem
  ou /net/$O/$1/msp
  echo "$O: $1 ($2) ${3}"
}
tls() { # name
  $CLI enroll -u http://$1:pw@$CA --enrollment.profile tls --csr.hosts $1,localhost -M /net/$O/$1/tlsmsp >/dev/null 2>&1
  mkdir -p /net/$O/$1/tls
  cp /net/$O/$1/tlsmsp/tlscacerts/*.pem /net/$O/$1/tls/ca.crt
  cp /net/$O/$1/tlsmsp/signcerts/cert.pem /net/$O/$1/tls/server.crt
  cp /net/$O/$1/tlsmsp/keystore/*_sk /net/$O/$1/tls/server.key
}

start_org orderer
for i in 1 2 3; do identity orderer$i orderer; tls orderer$i; done
identity ordereradmin admin; tls ordereradmin

start_org org1
identity peer-org1 peer; tls peer-org1; identity org1admin admin
for r in producer collection packager logistics retailer; do identity $r client "beechain.role=$r:ecert"; done
identity consumer client

start_org org2
identity peer-org2 peer; tls peer-org2; identity org2admin admin
for r in lab cert ctab insspa; do identity $r client "beechain.role=$r:ecert"; done
identity norole client

chmod -R a+rX /net
touch /net/enrolled
