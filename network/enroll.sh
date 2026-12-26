#!/bin/sh
# Creates every identity (certificates) with the Fabric CAs, over TLS. Passwords are random and used once.
set -e
umask 077
[ -f /net/pub/enrolled ] && { echo "identities already created"; exit 0; }
CLI=fabric-ca-client

ou() { # tells Fabric how to recognise admins, peers, orderers and clients
  printf 'NodeOUs:\n  Enable: true\n' > "$1/config.yaml"
  for k in Client Peer Admin Orderer; do
    printf '  %sOUIdentifier:\n    Certificate: cacerts/ca.pem\n    OrganizationalUnitIdentifier: %s\n' "$k" "$(echo $k | tr A-Z a-z)" >> "$1/config.yaml"
  done
}
random() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
start_org() { # org
  O=$1; CA=ca-$O:7054; export FABRIC_CA_CLIENT_HOME=/tmp/$O FABRIC_CA_CLIENT_TLS_CERTFILES=/ca/$O/server/ca-cert.pem
  n=0; until [ -s /ca/$O/password ] && $CLI enroll -u https://admin:$(cat /ca/$O/password)@$CA >/tmp/log 2>&1; do n=$((n+1)); [ $n -lt 60 ] || { echo "CA $CA unreachable"; cat /tmp/log; exit 1; }; sleep 1; done
  mkdir -p /net/pub/$O/msp/cacerts /net/pub/$O/msp/tlscacerts
  cp /ca/$O/server/ca-cert.pem /net/pub/$O/msp/cacerts/ca.pem
  cp /ca/$O/server/ca-cert.pem /net/pub/$O/msp/tlscacerts/ca.pem
  ou /net/pub/$O/msp
}
identity() { # name type folder [attributes]
  PW=$(random); DIR=$3
  $CLI register --id.name $1 --id.secret $PW --id.type $2 --id.maxenrollments 2 ${4:+--id.attrs "$4"} -u https://$CA >/dev/null 2>&1
  $CLI enroll -u https://$1:$PW@$CA -M $DIR/msp >/dev/null 2>&1
  mv $DIR/msp/cacerts/*.pem $DIR/msp/cacerts/ca.pem
  ou $DIR/msp
  echo "$O: $1 ($2) ${4}"
}
tls() { # TLS certificate of the identity just created
  $CLI enroll -u https://$1:$PW@$CA --enrollment.profile tls --csr.hosts $1,localhost -M /tmp/tls-$1 >/dev/null 2>&1
  mkdir -p $DIR/tls
  cp /tmp/tls-$1/tlscacerts/*.pem $DIR/tls/ca.crt
  cp /tmp/tls-$1/signcerts/cert.pem $DIR/tls/server.crt
  cp /tmp/tls-$1/keystore/*_sk $DIR/tls/server.key
}
user() { identity $1 client /net/users/$O/$1 "$2"; } # name [attributes]

start_org orderer
for i in 1 2 3; do
  identity orderer$i orderer /net/orderer/orderer$i; tls orderer$i
  cp /net/orderer/orderer$i/tls/server.crt /net/pub/orderer/orderer$i.crt
done
identity ordereradmin admin /net/admins/ordereradmin; tls ordereradmin

for o in org1 org2; do
  start_org $o
  identity peer-$o peer /net/$o/peer-$o; tls peer-$o
  identity ${o}admin admin /net/admins/${o}admin
  # The peer and the contract service identify each other with certificates
  identity chaincode-$o client /net/$o/chaincode-$o; tls chaincode-$o
  identity peer-to-chaincode-$o client /net/admins/peer-to-chaincode-$o; tls peer-to-chaincode-$o
  [ $o = org2 ] || { user producer2 "beechain.role=producer:ecert"; for r in producer collection packager logistics retailer; do user $r "beechain.role=$r:ecert"; done; user consumer; }
done
# Two users of Org2 for the tests: one claims a laboratory badge, one has no role
user fakelab "beechain.role=lab:ecert"; user norole

# Each control body has its own organization and its own certificate authority
start_org lab; user lab; user lab2
start_org cert; user cert
start_org ctab; user ctab
start_org insspa; user insspa

touch /net/pub/enrolled
