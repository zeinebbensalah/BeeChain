#!/bin/bash
# Creates the channel "honey" and deploys the BeeChain contract on both organizations.
set -e
[ -f /net/pub/ready ] && { echo "network already set up"; exit 0; }
retry() { for i in $(seq 30); do "$@" >/tmp/log 2>&1 && return 0; sleep 1; done; echo "FAILED: $*"; cat /tmp/log; exit 1; }
as() { # org: use that organization's administrator and peer
  export CORE_PEER_LOCALMSPID=$([ $1 = org1 ] && echo Org1MSP || echo Org2MSP)
  export CORE_PEER_ADDRESS=peer-$1:7051 CORE_PEER_MSPCONFIGPATH=/net/admins/$1admin/msp CORE_PEER_TLS_ENABLED=true CORE_PEER_TLS_ROOTCERT_FILE=/net/pub/$1/msp/tlscacerts/ca.pem
}
OCA=/net/pub/orderer/msp/tlscacerts/ca.pem; A=/net/admins/ordereradmin/tls
pem() { awk '{printf "%s\\n", $0}' "$1"; } # a certificate on one line, for JSON
ORD="-o orderer1:7050 --tls --cafile $OCA"

echo "1. channel"
FABRIC_CFG_PATH=/network configtxgen -profile BeeChain -channelID honey -outputBlock /net/pub/honey.block
for i in 1 2 3; do retry osnadmin channel join --channelID honey --config-block /net/pub/honey.block -o orderer$i:7053 --ca-file $OCA --client-cert $A/server.crt --client-key $A/server.key; done
for o in org1 org2; do as $o; retry peer channel join -b /net/pub/honey.block; done

echo "2. contract"
for o in org1 org2; do
  as $o; W=$(mktemp -d); cd $W
  T=/net/admins/peer-to-chaincode-$o/tls # mutual TLS between the peer and the contract
  printf '{"address":"chaincode-%s:9999","dial_timeout":"10s","tls_required":true,"client_auth_required":true,"client_key":"%s","client_cert":"%s","root_cert":"%s"}' \
    $o "$(pem $T/server.key)" "$(pem $T/server.crt)" "$(pem /net/pub/$o/msp/tlscacerts/ca.pem)" > connection.json
  echo '{"type":"ccaas","label":"beechain_1"}' > metadata.json
  tar czf code.tar.gz connection.json; tar czf beechain.tgz metadata.json code.tar.gz
  retry peer lifecycle chaincode install beechain.tgz
  ID=$(peer lifecycle chaincode calculatepackageid beechain.tgz)
  echo $ID > /net/pub/ccid-$o
  retry peer lifecycle chaincode approveformyorg $ORD -C honey -n beechain -v 1.0 --sequence 1 --package-id $ID
done
retry peer lifecycle chaincode commit $ORD -C honey -n beechain -v 1.0 --sequence 1 \
  --peerAddresses peer-org1:7051 --tlsRootCertFiles /net/pub/org1/msp/tlscacerts/ca.pem --peerAddresses peer-org2:7051 --tlsRootCertFiles /net/pub/org2/msp/tlscacerts/ca.pem
peer lifecycle chaincode querycommitted -C honey -n beechain
touch /net/pub/ready; echo "BeeChain network ready"
