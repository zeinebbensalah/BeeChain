'use strict';
const BeeChain = require('../lib/beechain');
const cc = new BeeChain();
const state = new Map(); let clock = 1780000000, txn = 0; const stats = { reads: 0, writes: 0 };
const iter = (items) => { let i = 0; return { next: async () => i < items.length ? { value: items[i++], done: false } : { value: undefined, done: true }, close: async () => {} }; };
function stub() {
  const id = 'tx' + (++txn); clock += 60;
  return {
    getState: async k => { stats.reads++; return state.has(k) ? Buffer.from(state.get(k)) : Buffer.alloc(0); },
    putState: async (k, v) => { stats.writes++; state.set(k, v.toString()); },
    createCompositeKey: (t, a) => '\u0000' + t + '\u0000' + a.join('\u0000') + '\u0000',
    getStateByPartialCompositeKey: async (t, a) => { const p = '\u0000' + t + '\u0000' + a.join('\u0000') + '\u0000';
      return iter([...state].filter(([k]) => k.startsWith(p)).map(([key, v]) => ({ key, value: Buffer.from(v) }))); },
    getStateByRange: async (s, e) => iter([...state].filter(([k]) => k >= s && k < e).map(([key, v]) => ({ key, value: Buffer.from(v) }))),
    getTxTimestamp: () => ({ seconds: { low: clock } }), getTxID: () => id, setEvent: () => {},
  };
}
const ident = (msp, id) => ({ getMSPID: () => msp, getID: () => id });
const U = { prod: ident('ProducerMSP', 'producer1'), prod2: ident('ProducerMSP', 'producer2'), col: ident('CollectionMSP', 'collect1'),
  lab: ident('LabMSP', 'lab1'), cert: ident('CertBodyMSP', 'certbody1'), certX: ident('CertBodyMSP', 'fakecert'), ctab: ident('CTABMSP', 'ctab'),
  pack: ident('PackagerMSP', 'packager1'), insp: ident('INSSPAMSP', 'insspa'), cons: ident('RetailerMSP', 'anon') };
const results = []; const lat = [];
async function call(who, fn, ...args) { const ctx = { stub: stub(), clientIdentity: U[who] }; const t = process.hrtime.bigint();
  const r = await cc[fn](ctx, ...args.map(a => typeof a === 'number' ? String(a) : a)); lat.push(Number(process.hrtime.bigint() - t) / 1e6); return r; }
async function expectFail(name, who, code, fn, ...args) {
  try { await call(who, fn, ...args); results.push({ name, pass: false, note: 'no error raised' }); }
  catch (e) { results.push({ name, pass: e.message.startsWith(code), note: e.message }); }
}
async function expectOk(name, fn) { try { const v = await fn(); results.push({ name, pass: v !== false, note: 'ok' }); return v; } catch (e) { results.push({ name, pass: false, note: e.message }); } }

(async () => {
  // main flow
  await expectOk('T1 Producer creates batch B1 (100 kg)', () => call('prod', 'CreateBatch', 'B1', 'AP-07', 'Beja', '2026-06-10', 'thyme', 100, 'manual extraction'));
  await expectOk('T2 Producer dispatches B1 to collection center', () => call('prod', 'DispatchTransfer', 'B1', 'collect1', 100, 'DSP-001'));
  await expectOk('T3 Collection center confirms receipt', () => call('col', 'ConfirmReceipt', 'B1', 100, 'true'));
  await expectOk('T4 Lab records PASS test', () => call('lab', 'RecordLabTest', 'LT1', 'B1', 'S1', '2026-06-20', JSON.stringify({ moisture: 17.8, HMF: 12, sucrose: 2.1 }), 'PASS', 'a3f9c1'));
  await expectOk('T5 CTAB publishes approved bodies', () => call('ctab', 'PublishApprovedBodies', 'v2026-1', JSON.stringify([{ id: 'certbody1', scope: ['ORGANIC'], status: 'APPROVED' }]), 'CTAB-LIST-2026'));
  await expectOk('T6 Approved body issues organic certificate', () => call('cert', 'IssueCertificate', 'C1', 'B1', 'ORGANIC', 'apiary', '2026-06-25', '2027-06-25', 'AUD-77', 'b7e2d0'));
  await expectOk('T7 Collection center dispatches to packager', () => call('col', 'DispatchTransfer', 'B1', 'packager1', 100, 'DSP-002'));
  await expectOk('T8 Packager confirms receipt', () => call('pack', 'ConfirmReceipt', 'B1', 100, 'true'));
  await expectOk('T9 Packager creates lot L1 (95 kg from 100 kg)', () => call('pack', 'PackageLot', 'L1', JSON.stringify([{ batchId: 'B1', usedKg: 100 }]), '2026-07-02', 95, 'Thyme honey 500g'));
  const v = await expectOk('T10 Consumer verification returns trusted=true', async () => { const r = await call('cons', 'VerifyProduct', 'L1'); return r.trusted && r.flags.validCertificate; });

  // N16: Revoked certificate must make the product untrusted
  await expectOk('N16 Revoked certificate makes product untrusted', async () => {
    await call('cert', 'RevokeCertificate', 'C1', 'B1');

    const r = await call('cons', 'VerifyProduct', 'L1');

    return (
      r.flags.validCertificate === false &&
      r.trusted === false
    );
  });

  // negative / fraud scenarios
  await expectFail('N1 Lab cannot create a batch (role check)', 'lab', 'ACCESS_DENIED', 'CreateBatch', 'BX', 'a', 'b', 'c', 'd', 10, 'e');
  await expectFail('N2 Unapproved body cannot issue certificate', 'certX', 'NOT_APPROVED', 'IssueCertificate', 'C2', 'B1', 'ORGANIC', 'x', '2026-06-25', '2027-06-25', 'A', 'h');
  await expectFail('N3 Duplicate batch ID rejected', 'prod', 'EXISTS', 'CreateBatch', 'B1', 'AP', 'Beja', '2026-06-10', 'thyme', 5, 'x');
  await expectFail('N4 Non-owner cannot dispatch batch', 'prod2', 'ACCESS_DENIED', 'DispatchTransfer', 'B1', 'x', 1, 'r');
  await call('prod', 'CreateBatch', 'B2', 'AP-09', 'Kef', '2026-06-11', 'eucalyptus', 50, 'x');
  await call('prod', 'DispatchTransfer', 'B2', 'packager1', 50, 'DSP-003'); 
  await call('pack', 'ConfirmReceipt', 'B2', 50, 'true');
  await call('lab', 'RecordLabTest',
  'LT2PASS',
  'B2',
  'S2',
  '2026-06-21',
  JSON.stringify({ HMF: 15 }),
  'PASS',
  'pass001'
);

  await expectFail('N5 Mass balance: 80 kg lot from 50 kg input (mixing/dilution)', 'pack', 'MASS_BALANCE', 'PackageLot', 'L2', JSON.stringify([{ batchId: 'B2', usedKg: 50 }]), '2026-07-03', 80, 'x');
  await expectFail('N6 Over-draw: 60 kg used from 50 kg batch', 'pack', 'INVALID', 'PackageLot', 'L3', JSON.stringify([{ batchId: 'B2', usedKg: 60 }]), '2026-07-03', 50, 'x');
  await expectFail('N7 Wrong receiver cannot confirm receipt', 'col', 'ACCESS_DENIED', 'ConfirmReceipt', 'B2', 50, 'true');
  await call('lab', 'RecordLabTest', 'LT2FAIL', 'B2', 'S2', '2026-06-22', JSON.stringify({ HMF: 90 }), 'FAIL', 'ff00');
  await expectFail('N8 Batch that failed lab test cannot be packaged', 'pack', 'BLOCKED', 'PackageLot', 'L4', JSON.stringify([{ batchId: 'B2', usedKg: 10 }]), '2026-07-03', 10, 'x');

// Additional security scenarios

// B3: Test duplicate batch input
await call('prod', 'CreateBatch', 'B3', 'AP-10', 'Beja', '2026-06-12', 'thyme', 20, 'x');
await call('prod', 'DispatchTransfer', 'B3', 'packager1', 20, 'DSP-004');
await call('pack', 'ConfirmReceipt', 'B3', 20, 'true');

await call('lab', 'RecordLabTest', 'LT3', 'B3', 'S3', '2026-06-23',
  JSON.stringify({ HMF: 15 }), 'PASS', 'pass003');

await expectFail(
  'N9 Duplicate batch input rejected',
  'pack',
  'DUPLICATE',
  'PackageLot',
  'L5',
  JSON.stringify([
    { batchId: 'B3', usedKg: 5 },
    { batchId: 'B3', usedKg: 5 }
  ]),
  '2026-07-04',
  10,
  'x'
);

// B4: Test packaging without laboratory approval
await call('prod', 'CreateBatch', 'B4', 'AP-11', 'Kef', '2026-06-13', 'eucalyptus', 20, 'x');
await call('prod', 'DispatchTransfer', 'B4', 'packager1', 20, 'DSP-005');
await call('pack', 'ConfirmReceipt', 'B4', 20, 'true');

await expectFail(
  'N10 Untested batch cannot be packaged',
  'pack',
  'BLOCKED',
  'PackageLot',
  'L6',
  JSON.stringify([{ batchId: 'B4', usedKg: 10 }]),
  '2026-07-04',
  10,
  'x'
);

// Transfer security scenarios

// Create a new batch for transfer validation
await call('prod', 'CreateBatch', 'B5', 'AP-12', 'Beja', '2026-06-14', 'thyme', 20, 'x');

// N11: Zero quantity rejected
await expectFail(
  'N11 Zero quantity transfer rejected',
  'prod', 'INVALID', 'DispatchTransfer',
  'B5', 'packager1', 0, 'DSP-006'
);

// N12: Negative quantity rejected
await expectFail(
  'N12 Negative quantity transfer rejected',
  'prod', 'INVALID', 'DispatchTransfer',
  'B5', 'packager1', -5, 'DSP-007'
);

// N13: Partial quantity transfer rejected
await expectFail(
  'N13 Partial quantity transfer rejected',
  'prod', 'INVALID', 'DispatchTransfer',
  'B5', 'packager1', 10, 'DSP-008'
);

// Create a valid transfer
await call('prod', 'DispatchTransfer', 'B5', 'packager1', 20, 'DSP-009');

// N14: Receiver cannot claim more than dispatched
await expectFail(
  'N14 Excess received quantity rejected',
  'pack', 'INVALID', 'ConfirmReceipt',
  'B5', 25, 'true'
);

// N15: Receiver cannot accept a smaller quantity
await expectFail(
  'N15 Short received quantity rejected',
  'pack', 'INVALID', 'ConfirmReceipt',
  'B5', 15, 'true'
);

// T13: Rejected delivery preserves ownership
await expectOk(
  'T13 Rejected transfer preserves producer ownership',
  () => call('pack', 'ConfirmReceipt', 'B5', 0, 'false')
);

// T14: Producer can dispatch again after rejection
await expectOk(
  'T14 Producer can dispatch after rejected transfer',
  () => call('prod', 'DispatchTransfer', 'B5', 'packager1', 20, 'DSP-010')
);

// T15: Valid transfer accepted after rejection
await expectOk(
  'T15 Valid transfer accepted after rejection',
  () => call('pack', 'ConfirmReceipt', 'B5', 20, 'true')
);



  // recall propagation
  await call('insp', 'RecordInspection', 'I1', 'B1', 'adulteration suspected', 'false', 'true');
  await expectOk('T11 Recall of B1 propagates to lot L1', async () => (await call('cons', 'VerifyProduct', 'L1')).status === 'WITHDRAWN');
  await expectOk('T12 Recalled lot no longer "trusted"', async () => (await call('cons', 'VerifyProduct', 'L1')).flags.noRecall === false);
  const pass = results.filter(r => r.pass).length;
  const sorted = [...lat].sort((a, b) => a - b);
  const out = { results, pass, total: results.length, invocations: lat.length, stateReads: stats.reads, stateWrites: stats.writes,
    meanMs: +(lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(3), p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(3) };
  require('fs').writeFileSync('test-results.json', JSON.stringify(out, null, 1));
  results.forEach(r => console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name + (r.pass ? '' : ' -> ' + r.note)));
  console.log(`\n${pass}/${results.length} passed; ${lat.length} invocations; reads ${stats.reads} writes ${stats.writes}; mean ${out.meanMs}ms p95 ${out.p95Ms}ms`);
})();
