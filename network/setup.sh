#!/bin/bash
# Creates the channel "honey" and deploys the BeeChain contract on both organizations.
set -e
[ -f /net/ready ] && { echo "network already set up"; exit 0; }
retry() { for i in $(seq 30); do "$@" >/tmp/log 2>&1 && return 0; sleep 1; done; echo "FAILED: $*"; cat /tmp/log; exit 1; }
as() { # org: use that organization's administrator and peer
  export CORE_PEER_LOCALMSPID=$([ $1 = org1 ] && echo Org1MSP || echo Org2MSP)
  export CORE_PEER_ADDRESS=peer-$1:7051 CORE_PEER_MSPCONFIGPATH=/net/$1/$1admin/msp CORE_PEER_TLS_ENABLED=true CORE_PEER_TLS_ROOTCERT_FILE=/net/$1/peer-$1/tls/ca.crt
}
OCA=/net/orderer/orderer1/tls/ca.crt; A=/net/orderer/ordereradmin/tls
ORD="-o orderer1:7050 --tls --cafile $OCA"

echo "1. channel"
FABRIC_CFG_PATH=/network configtxgen -profile BeeChain -channelID honey -outputBlock /net/honey.block
for i in 1 2 3; do retry osnadmin channel join --channelID honey --config-block /net/honey.block -o orderer$i:7053 --ca-file $OCA --client-cert $A/server.crt --client-key $A/server.key; done
for o in org1 org2; do as $o; retry peer channel join -b /net/honey.block; done

echo "2. contract"
for o in org1 org2; do
  as $o; W=$(mktemp -d); cd $W
  echo "{\"address\":\"chaincode-$o:9999\",\"dial_timeout\":\"10s\",\"tls_required\":false}" > connection.json
  echo '{"type":"ccaas","label":"beechain_1"}' > metadata.json
  tar czf code.tar.gz connection.json; tar czf /net/beechain-$o.tgz metadata.json code.tar.gz
  retry peer lifecycle chaincode install /net/beechain-$o.tgz
  ID=$(peer lifecycle chaincode calculatepackageid /net/beechain-$o.tgz)
  echo $ID > /net/ccid-$o
  retry peer lifecycle chaincode approveformyorg $ORD -C honey -n beechain -v 1.0 --sequence 1 --package-id $ID
done
retry peer lifecycle chaincode commit $ORD -C honey -n beechain -v 1.0 --sequence 1 \
  --peerAddresses peer-org1:7051 --tlsRootCertFiles /net/org1/peer-org1/tls/ca.crt --peerAddresses peer-org2:7051 --tlsRootCertFiles /net/org2/peer-org2/tls/ca.crt
peer lifecycle chaincode querycommitted -C honey -n beechain
touch /net/ready; echo "BeeChain network ready"
