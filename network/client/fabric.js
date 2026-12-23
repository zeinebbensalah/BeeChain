'use strict';
// Connects a user to the network with the certificate and private key created by enroll.sh
const fs = require('fs'), crypto = require('crypto'), grpc = require('@grpc/grpc-js');
const { connect, hash, signers } = require('@hyperledger/fabric-gateway');
const ORG = { org1: 'Org1MSP', org2: 'Org2MSP' };
const USERS = { producer: 'org1', collection: 'org1', packager: 'org1', logistics: 'org1', retailer: 'org1', consumer: 'org1',
  lab: 'org2', cert: 'org2', ctab: 'org2', insspa: 'org2', norole: 'org2' };
const peers = {}, cache = {};
function user(name) {
  if (cache[name]) return cache[name];
  const org = USERS[name], dir = `/net/${org}/${name}/msp`;
  peers[org] ??= new grpc.Client(`peer-${org}:7051`, grpc.credentials.createSsl(fs.readFileSync(`/net/${org}/peer-${org}/tls/ca.crt`)));
  const deadline = ms => () => ({ deadline: Date.now() + ms });
  const gateway = connect({ client: peers[org], hash: hash.sha256,
    identity: { mspId: ORG[org], credentials: fs.readFileSync(`${dir}/signcerts/cert.pem`) },
    signer: signers.newPrivateKeySigner(crypto.createPrivateKey(fs.readFileSync(`${dir}/keystore/${fs.readdirSync(`${dir}/keystore`)[0]}`))),
    evaluateOptions: deadline(30000), endorseOptions: deadline(30000), submitOptions: deadline(15000), commitStatusOptions: deadline(60000) });
  const network = gateway.getNetwork('honey');
  return cache[name] = { gateway, network, contract: network.getContract('beechain') };
}
const parse = b => { const t = Buffer.from(b).toString(); try { return JSON.parse(t); } catch { return t; } };
const str = a => a.map(String);
// submit = write (endorsed, ordered, committed); read = query on one peer, nothing written
const submit = async (u, fn, ...a) => parse(await user(u).contract.submitTransaction(fn, ...str(a)));
const read = async (u, fn, ...a) => parse(await user(u).contract.evaluateTransaction(fn, ...str(a)));
const reason = e => [e.message, ...(e.details || []).map(d => d.message)].join(' | ');
const close = () => { Object.values(cache).forEach(c => c.gateway.close()); Object.values(peers).forEach(p => p.close()); };
const save = (file, data) => fs.writeFileSync(`/results/${file}`, JSON.stringify(data, null, 1));
module.exports = { user, submit, read, reason, close, save, parse };
