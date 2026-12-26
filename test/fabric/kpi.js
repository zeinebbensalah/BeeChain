'use strict';
// KPI measurements on the real network. Usage: node kpi.js journeys | load | reads | recall | failover [seconds]
const { user, submit, submitRetry, read, reason, close, save } = require('./fabric');
const { createHash } = require('crypto');
// Targets, fixed before measuring
const TARGET = { writeP95ms: 3000, tps: 50, success: 0.99, verifyP95ms: 500, recallP95ms: 1000, bytesPerTx: 10240 };
const run = Date.now().toString(36), today = new Date().toISOString().slice(0, 10), next = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stats = a => { const s = [...a].sort((x, y) => x - y), q = p => +(s[Math.ceil(p * s.length) - 1] ?? NaN).toFixed(1); return { n: s.length, p50: q(.5), p95: q(.95), max: q(1) }; };
const timed = async (list, fn) => { const t = performance.now(); const r = await fn(); list?.push(performance.now() - t); return r; };
const create = b => submit('producer', 'CreateBatch', b, 'AP-07', 'Beja', today, 'thyme', 100, 'x');
let packager, certId;
async function init() { packager = await read('packager', 'GetMyId'); certId = await read('cert', 'GetMyId'); }

// One honey journey, from the hive to the lot; T collects the time of each operation
async function journey(b, T = {}, used = 100) {
  const op = (name, fn) => timed(T[name] ??= [], fn);
  await op('CreateBatch', () => create(b));
  await op('DispatchTransfer', () => submit('producer', 'DispatchTransfer', b, packager, 100, 'D'));
  await op('ConfirmReceipt', () => submit('packager', 'ConfirmReceipt', b, 100, 'true'));
  await op('RecordLabTest', () => submit('lab', 'RecordLabTest', 'T', b, 'S', today, '{"moisture":17.8,"HMF":12}', 'PASS', createHash('sha256').update(b).digest('hex')));
  await op('IssueCertificate', () => submit('cert', 'IssueCertificate', 'C', b, 'ORGANIC', 'apiary', today, next, 'AUD', 'b'.repeat(64)));
  if (used) await op('PackageLot', () => submit('packager', 'PackageLot', 'L-' + b, JSON.stringify([{ batchId: b, usedKg: used }]), today, used, 'x', ''));
}
const publish = () => submit('ctab', 'PublishApprovedBodies', run, JSON.stringify([{ id: certId, scope: ['ORGANIC'], status: 'APPROVED' }]), 'CTAB');

const parts = {
  async journeys() { // 40 journeys, 10 at a time
    await publish(); const T = {}; let failed = 0;
    for (let r = 0; r < 4; r++) await Promise.all(Array.from({ length: 10 }, (_, i) => journey(`J${run}-${r}-${i}`, T).catch(e => { failed++; console.log(reason(e)); })));
    return { failed, operations: Object.fromEntries(Object.entries(T).map(([k, v]) => [k, stats(v)])) };
  },
  async load() { // open loop: transactions are sent at a fixed rate, whatever the network answers
    const shot = async (rate, secs, tag) => {
      const lat = [], errors = {}, all = []; let last = 0; const t0 = performance.now();
      for (let i = 0; i < rate * secs; i++) {
        const wait = t0 + i * 1000 / rate - performance.now(); if (wait > 1) await sleep(wait);
        all.push(timed(lat, () => create(`${tag}-${i}`)).then(() => { last = performance.now(); }, e => { const k = reason(e).slice(0, 120); errors[k] = (errors[k] || 0) + 1; }));
      }
      const sendSecs = (performance.now() - t0) / 1000; await Promise.all(all);
      return { rate, sent: all.length, committed: lat.length, success: +(lat.length / all.length).toFixed(4), sentPerSec: +(all.length / sendSecs).toFixed(1), tps: +(lat.length / ((last - t0) / 1000)).toFixed(1), latency: stats(lat), errors };
    };
    await shot(20, 5, `W${run}`); // warm-up, not counted
    const out = []; for (let rep = 1; rep <= 3; rep++) for (const rate of [10, 50, 100, 200]) { const r = { rep, ...await shot(rate, 10, `P${run}-${rep}-${rate}`) }; console.log(JSON.stringify(r)); out.push(r); }
    return out;
  },
  async reads() { // closed loop: each virtual consumer asks again as soon as it gets an answer
    await publish(); await journey(`V${run}`); const out = [];
    for (const users of [1, 10, 50]) {
      const lat = []; let errors = 0; const t0 = performance.now(), end = t0 + 10000;
      await Promise.all(Array.from({ length: users }, async () => { while (performance.now() < end) await timed(lat, () => read('consumer', 'VerifyProduct', `L-V${run}`)).catch(() => errors++); }));
      out.push({ users, perSec: +(lat.length / ((performance.now() - t0) / 1000)).toFixed(1), errors, latency: stats(lat) }); console.log(JSON.stringify(out.at(-1)));
    }
    return out;
  },
  async recall() { // the recall uses an index from batch to lots: does its cost depend on the size of the ledger?
    await publish(); const batches = Array.from({ length: 150 }, (_, i) => `Q${run}-${i}`), out = []; let added = 0, failed = 0;
    for (let i = 0; i < 150; i += 50) await Promise.all(batches.slice(i, i + 50).map(b => journey(b, {}, 0)));
    const measure = async () => { const lat = []; for (let i = 0; i < 20; i++) await timed(lat, () => read('insspa', 'RecordInspection', 'I' + i, batches[0], 'x', 'false', 'true')); out.push({ lotsAdded: added, latency: stats(lat) }); console.log(JSON.stringify(out.at(-1))); };
    await measure();
    for (let r = 0; r < 12; r++) {
      await Promise.all(batches.map((b, i) => submit('packager', 'PackageLot', `${b}-L${r}`, JSON.stringify([{ batchId: b, usedKg: 1 }]), today, 1, 'x', '').then(() => added++, () => failed++)));
      if ([1, 5, 11].includes(r)) await measure();
    }
    const t = []; await timed(t, () => submit('insspa', 'RecordInspection', 'REAL', batches[0], 'x', 'false', 'true'));
    return { failed, scan: out, realRecallMs: +t[0].toFixed(0), lotsWithdrawn: 12 };
  },
  async failover(secs = 60) { // 5 transactions per second while containers are stopped from outside
    const log = [], all = [], t0 = performance.now(); console.log('START');
    for (let i = 0; i < secs * 5; i++) { const at = (performance.now() - t0) / 1000; all.push(timed(null, () => submitRetry('producer', 'CreateBatch', [`F${run}-${i}`, 'AP-07', 'Beja', today, 'thyme', 100, 'x'])).then(() => log.push({ at, done: (performance.now() - t0) / 1000, ok: true }), e => log.push({ i, at, done: (performance.now() - t0) / 1000, ok: false, why: reason(e).slice(0, 160) }))); await sleep(200); }
    await Promise.all(all); await sleep(3000);
    // A failed answer does not say whether the transaction was written: look in the ledger
    for (const x of log.filter(x => !x.ok)) x.onLedger = await read('consumer', 'GetProvenance', `F${run}-${x.i}`).then(() => true, () => false);
    return log.sort((a, b) => a.at - b.at).map(x => ({ ...x, at: +x.at.toFixed(1), done: +x.done.toFixed(1) }));
  },
};
(async () => { const [, , part, arg] = process.argv; await init(); const data = await parts[part](arg && Number(arg)); save(`kpi-${part}.json`, { date: new Date().toISOString(), target: TARGET, data }); if (part !== 'failover') console.log(JSON.stringify(data)); close(); })().catch(e => { console.error(reason(e)); process.exit(1); });
