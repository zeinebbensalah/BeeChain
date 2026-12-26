'use strict';
// Connects a user to the network with the certificate and private key created by enroll.sh
const fs = require('fs'), crypto = require('crypto'), grpc = require('@grpc/grpc-js');
const { connect, hash, signers } = require('@hyperledger/fabric-gateway');
const ORG = { org1: 'Org1MSP', org2: 'Org2MSP', lab: 'LabMSP', cert: 'CertBodyMSP', ctab: 'CTABMSP', insspa: 'INSSPAMSP' };
const USERS = { producer: 'org1', producer2: 'org1', collection: 'org1', packager: 'org1', logistics: 'org1', retailer: 'org1', consumer: 'org1',
  lab: 'lab', lab2: 'lab', cert: 'cert', ctab: 'ctab', insspa: 'insspa', norole: 'org2', fakelab: 'org2' };
const peers = {}, cache = {};
function user(name) {
  if (cache[name]) return cache[name];
  const org = USERS[name], dir = `/net/users/${org}/${name}/msp`, peer = org === 'org1' ? 'org1' : 'org2'; // the control bodies use the peer of Org2
  peers[peer] ??= new grpc.Client(`peer-${peer}:7051`, grpc.credentials.createSsl(fs.readFileSync(`/net/pub/${peer}/msp/tlscacerts/ca.pem`)));
  const deadline = ms => () => ({ deadline: Date.now() + ms });
  const gateway = connect({ client: peers[peer], hash: hash.sha256,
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
// A write can fail without an answer, for example when the leading ordering node stops. Send it again with the same ID:
// the contract refuses a duplicate, so EXISTS on a second attempt means that the first one was written.
const REFUSED = /(ACCESS_DENIED|INVALID|BLOCKED|PENDING|NOT_FOUND|NOT_APPROVED|NO_CTAB_LIST|MASS_BALANCE|DUPLICATE|LOSS): /;
async function submitRetry(u, fn, args, seconds = 90) {
  const end = Date.now() + seconds * 1000;
  for (let n = 1; ; n++) {
    try { return await submit(u, fn, ...args); } catch (e) {
      const why = reason(e);
      if (why.includes('EXISTS: ')) { if (n > 1) return 'already written'; throw e; }
      if (REFUSED.test(why) || Date.now() > end) throw e;
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}
const close = () => { Object.values(cache).forEach(c => c.gateway.close()); Object.values(peers).forEach(p => p.close()); };
const save = (file, data) => fs.writeFileSync(`/results/${file}`, JSON.stringify(data, null, 1));
module.exports = { user, submit, submitRetry, read, reason, close, save, parse };
