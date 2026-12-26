'use strict';
const BeeChain = require('../lib/beechain');
const cc = new BeeChain();
const state = new Map(); let clock = 1783000000 /* 2 July 2026: after certificate C1 starts */, txn = 0; const stats = { reads: 0, writes: 0 };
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
// role = the job written in the user's Fabric certificate (attribute "beechain.role"), null if there is none
const ident = (msp, id, role = null) => ({ getMSPID: () => msp, getID: () => id, getAttributeValue: name => (name === 'beechain.role' ? role : null) });
const U = { prod: ident('ProducerMSP', 'producer1'), prod2: ident('ProducerMSP', 'producer2'), col: ident('CollectionMSP', 'collect1'),
  lab: ident('LabMSP', 'lab1'), cert: ident('CertBodyMSP', 'certbody1'), certX: ident('CertBodyMSP', 'fakecert'), ctab: ident('CTABMSP', 'ctab'),
  pack: ident('PackagerMSP', 'packager1'), insp: ident('INSSPAMSP', 'insspa'), cons: ident('RetailerMSP', 'anon') };
// Users of the two-organisation Fabric test network
Object.assign(U, {
  prodOrg1: ident('Org1MSP', 'org1-producer', 'producer'), packOrg1: ident('Org1MSP', 'org1-packager', 'packager'),
  labOrg2: ident('Org2MSP', 'org2-lab', 'lab'), certOrg2: ident('Org2MSP', 'org2-cert', 'cert'), ctabOrg2: ident('Org2MSP', 'org2-ctab', 'ctab'),
  noRoleOrg2: ident('Org2MSP', 'org2-norole'), fakeLabOrg1: ident('Org1MSP', 'org1-fakelab', 'lab'),
});
const results = []; const lat = [];
async function call(who, fn, ...args) { const ctx = { stub: stub(), clientIdentity: U[who] }; const t = process.hrtime.bigint();
  const r = await cc[fn](ctx, ...args.map(a => typeof a === 'number' ? String(a) : a)); lat.push(Number(process.hrtime.bigint() - t) / 1e6); return r; }
async function expectFail(name, who, code, fn, ...args) {
  try { await call(who, fn, ...args); results.push({ name, pass: false, note: 'no error raised' }); }
  catch (e) { results.push({ name, pass: e.message.startsWith(code), note: e.message }); }
}
async function expectOk(name, fn) { try { const v = await fn(); results.push({ name, pass: v !== false, note: v === false ? 'unexpected result' : 'ok' }); return v; } catch (e) { results.push({ name, pass: false, note: e.message }); } }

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



  // Trust verdict: each test gets its own certified lot, so only one thing is wrong at a time
  const verify = (id) => call('cons', 'VerifyProduct', id);
  const labTest = (testId, assetId, status) => call('lab', 'RecordLabTest', testId, assetId, 'S-' + testId, '2026-07-02', '{}', status, 'hash');
  const inspect = (inspId, assetId, compliant, recall) => call('insp', 'RecordInspection', inspId, assetId, 'findings', compliant, recall);
  async function makeLot(batchId, lotId, certStart = '2026-06-25', certEnd = '2027-06-25') {
    await call('prod', 'CreateBatch', batchId, 'AP-20', 'Beja', '2026-06-15', 'thyme', 10, 'x');
    await call('prod', 'DispatchTransfer', batchId, 'packager1', 10, 'DSP-' + batchId);
    await call('pack', 'ConfirmReceipt', batchId, 10, 'true');
    await labTest('LT-' + batchId, batchId, 'PASS');
    await call('cert', 'IssueCertificate', 'C-' + batchId, batchId, 'ORGANIC', 'apiary', certStart, certEnd, 'AUD', 'hash');
    await call('pack', 'PackageLot', lotId, JSON.stringify([{ batchId, usedKg: 10 }]), '2026-07-02', 10, 'x');
  }

  await expectOk('T16 Control: correct lot is trusted', async () => {
    await makeLot('B16', 'L16');
    return (await verify('L16')).trusted === true;
  });
  await expectOk('T17 Later lab FAIL on the batch removes trust', async () => {
    await makeLot('B17', 'L17');
    await labTest('LT17-FAIL', 'B17', 'FAIL');
    const r = await verify('L17');
    return r.trusted === false && r.flags.labPassed === false;
  });
  await expectOk('T18 Lab FAIL on the lot removes trust, later PASS restores it', async () => {
    await makeLot('B18', 'L18');
    await labTest('LT18-FAIL', 'L18', 'FAIL');
    const failed = await verify('L18');
    await labTest('LT18-PASS', 'L18', 'PASS');
    return failed.trusted === false && failed.flags.labPassed === false && (await verify('L18')).trusted === true;
  });
  await expectOk('T19 Non-compliant inspection removes trust, later compliant one restores it', async () => {
    await makeLot('B19', 'L19');
    await inspect('I19-BAD', 'L19', 'false', 'false');
    const failed = await verify('L19');
    await inspect('I19-OK', 'L19', 'true', 'false');
    return failed.trusted === false && failed.flags.inspectionPassed === false && (await verify('L19')).trusted === true;
  });
  await expectOk('T20 Certificate that has not started yet is not valid', async () => {
    await makeLot('B20', 'L20', '2030-01-01', '2031-01-01');
    const r = await verify('L20');
    return r.trusted === false && r.flags.validCertificate === false;
  });
  await expectOk('T21 Recall reaches a lot with an Arabic ID', async () => {
    await makeLot('B21', 'ÃƒËœÃ‚Â¹ÃƒËœÃ‚Â³Ãƒâ„¢Ã¢â‚¬Å¾1');
    await inspect('I21', 'B21', 'false', 'true');
    return (await verify('ÃƒËœÃ‚Â¹ÃƒËœÃ‚Â³Ãƒâ„¢Ã¢â‚¬Å¾1')).status === 'WITHDRAWN';
  });

  // ---- IDs, quantities and dates ----
  const createBatch = (id, { apiary = 'AP-30', date = '2026-06-15', kg = 10 } = {}) =>
    ['CreateBatch', id, apiary, 'Beja', date, 'thyme', kg, 'x'];
  const packageLot = (lotId, batchId, kg) =>
    ['PackageLot', lotId, JSON.stringify([{ batchId, usedKg: kg }]), '2026-07-02', kg, 'x'];
  const certify = (certId, assetId, expiry = '2027-06-25') =>
    ['IssueCertificate', certId, assetId, 'ORGANIC', 'apiary', '2026-06-25', expiry, 'AUD', 'hash'];
  const publish = (version, status) => call('ctab', 'PublishApprovedBodies', version,
    JSON.stringify([{ id: 'certbody1', scope: ['ORGANIC'], status }]), 'CTAB-LIST-2026');
  // A batch held by the packager, not tested yet
  async function batchAtPackager(id, kg = 10) {
    await call('prod', ...createBatch(id, { kg }));
    await call('prod', 'DispatchTransfer', id, 'packager1', kg, 'DSP-' + id);
    await call('pack', 'ConfirmReceipt', id, kg, 'true');
  }

  await batchAtPackager('B30');
  await labTest('LT30', 'B30', 'PASS');
  await expectFail('N17 Lot cannot reuse a batch ID', 'pack', 'EXISTS', ...packageLot('B30', 'B30', 5));
  await expectFail('N18 Batch cannot reuse a lot ID', 'prod', 'EXISTS', ...createBatch('L17'));
  await expectFail('N19 Empty batch ID rejected', 'prod', 'INVALID', ...createBatch(' '));
  await expectFail('N20 Batch without apiary rejected', 'prod', 'INVALID', ...createBatch('B31', { apiary: '' }));
  await expectFail('N21 Infinite quantity rejected', 'prod', 'INVALID', ...createBatch('B32', { kg: 'Infinity' }));
  await expectFail('N22 Impossible harvest date rejected', 'prod', 'INVALID', ...createBatch('B33', { date: '2026-02-31' }));
  
// X2: Zero batch quantity rejected without ledger modification
await expectOk(
  'X2 Zero batch quantity rejected without ledger modification',
  async () => {
    const writesBefore = stats.writes;
    const sizeBefore = state.size;
    let error = null;

    try {
      await call(
        'prod',
        'CreateBatch',
        'X2-ZERO',
        'AP-99',
        'Beja',
        '2026-06-15',
        'thyme',
        0,
        'audit test'
      );
    } catch (e) {
      error = e.message;
    }

    return (
      error !== null &&
      error.startsWith('INVALID') &&
      stats.writes === writesBefore &&
      state.size === sizeBefore
    );
  }
);

// X3: Invalid receipt must not cause partial ledger changes
await expectOk(
  'X3 Invalid receipt causes no partial ledger changes',
  async () => {
    await call(
      'prod',
      'CreateBatch',
      'X3-BATCH',
      'AP-X3',
      'Beja',
      '2026-06-15',
      'thyme',
      10,
      'audit test'
    );

    await call(
      'prod',
      'DispatchTransfer',
      'X3-BATCH',
      'packager1',
      10,
      'DSP-X3'
    );

    const beforeWrites = stats.writes;
    const beforeState = JSON.stringify([...state]);

    let error = null;

    try {
      await call('pack', 'ConfirmReceipt', 'X3-BATCH', 11, 'true');
    } catch (e) {
      error = e.message;
    }

    return (
      error !== null &&
      error.startsWith('INVALID') &&
      stats.writes === beforeWrites &&
      JSON.stringify([...state]) === beforeState
    );
  }
);

// X4: Unauthorized receipt must not cause partial ledger changes
await expectOk(
  'X4 Unauthorized receipt causes no partial ledger changes',
  async () => {
    await call(
      'prod',
      'CreateBatch',
      'X4-BATCH',
      'AP-X4',
      'Beja',
      '2026-06-15',
      'thyme',
      10,
      'audit test'
    );

    await call(
      'prod',
      'DispatchTransfer',
      'X4-BATCH',
      'packager1',
      10,
      'DSP-X4'
    );

    const beforeWrites = stats.writes;
    const beforeState = JSON.stringify([...state]);

    let error = null;

    try {
      await call('prod', 'ConfirmReceipt', 'X4-BATCH', 10, 'true');
    } catch (e) {
      error = e.message;
    }

    return (
      error !== null &&
      error.startsWith('ACCESS_DENIED') &&
      stats.writes === beforeWrites &&
      JSON.stringify([...state]) === beforeState
    );
  }
);

// X5: Invalid certificate date range must not cause partial ledger changes
await expectOk(
  'X5 Invalid certificate date range causes no partial ledger changes',
  async () => {
    await call(
      'prod',
      'CreateBatch',
      'X5-BATCH',
      'AP-X5',
      'Beja',
      '2026-06-15',
      'thyme',
      10,
      'audit test'
    );

    await call(
      'prod',
      'DispatchTransfer',
      'X5-BATCH',
      'packager1',
      10,
      'DSP-X5'
    );

    await call(
      'pack',
      'ConfirmReceipt',
      'X5-BATCH',
      10,
      'true'
    );

    await call(
      'lab',
      'RecordLabTest',
      'LT-X5',
      'X5-BATCH',
      'S-X5',
      '2026-06-20',
      JSON.stringify({ HMF: 15 }),
      'PASS',
      'hash-X5'
    );

    const beforeWrites = stats.writes;
    const beforeState = JSON.stringify([...state]);

    let error = null;

    try {
      await call(
        'cert',
        'IssueCertificate',
        'C-X5',
        'X5-BATCH',
        'ORGANIC',
        'apiary',
        '2026-06-25',
        '2026-06-24',
        'AUD-X5',
        'hash-X5'
      );
    } catch (e) {
      error = e.message;
    }

    return (
      error !== null &&
      error.startsWith('INVALID') &&
      stats.writes === beforeWrites &&
      JSON.stringify([...state]) === beforeState
    );
  }
);
// X6: Batch creation timestamp must match Fabric transaction timestamp
await expectOk(
  'X6 Batch creation timestamp matches Fabric transaction timestamp',
  async () => {
    const expectedTimestamp = new Date((clock + 60) * 1000).toISOString();

    const batch = await call(
      'prod',
      'CreateBatch',
      'X6-BATCH',
      'AP-X6',
      'Beja',
      '2026-06-15',
      'thyme',
      10,
      'timestamp audit test'
    );

    return (
      batch.createdAt === expectedTimestamp &&
      !Number.isNaN(Date.parse(batch.createdAt)) &&
      new Date(batch.createdAt).toISOString() === batch.createdAt
    );
  }
);
// X7: Duplicate laboratory event ID cannot overwrite original record
await expectOk(
  'X7 Duplicate laboratory event ID cannot overwrite original record',
  async () => {
    await call(
      'prod',
      'CreateBatch',
      'X7-BATCH',
      'AP-X7',
      'Beja',
      '2026-06-15',
      'thyme',
      10,
      'event integrity audit'
    );

    const first = await call(
      'lab',
      'RecordLabTest',
      'X7-LAB',
      'X7-BATCH',
      'S-X7',
      '2026-06-20',
      JSON.stringify({ HMF: 12 }),
      'PASS',
      'hash-original'
    );

    const key = '\u0000ev\u0000X7-BATCH\u0000labtest\u0000X7-LAB\u0000';
    const originalStored = state.get(key);
    const originalWrites = stats.writes;

    let error = null;

    try {
      await call(
        'lab',
        'RecordLabTest',
        'X7-LAB',
        'X7-BATCH',
        'S-X7-ALTERED',
        '2026-06-21',
        JSON.stringify({ HMF: 99 }),
        'FAIL',
        'hash-altered'
      );
    } catch (e) {
      error = e.message;
    }

    return (
      error !== null &&
      error.startsWith('EXISTS: labtest X7-LAB') &&
      stats.writes === originalWrites &&
      state.get(key) === originalStored &&
      originalStored === JSON.stringify(first)
    );
  }
);
// X8: Only the original certificate issuer can revoke it
await expectOk(
  'X8 Unauthorized certificate revocation is rejected without modifying certificate',
  async () => {
    await call(
      'prod',
      'CreateBatch',
      'X8-BATCH',
      'AP-X8',
      'Beja',
      '2026-06-15',
      'thyme',
      10,
      'certificate authorization audit'
    );

    await call(
      'lab',
      'RecordLabTest',
      'X8-LAB',
      'X8-BATCH',
      'S-X8',
      '2026-06-20',
      JSON.stringify({ HMF: 12 }),
      'PASS',
      'hash-x8'
    );

    const first = await call(
      'cert',
      'IssueCertificate',
      'X8-CERT',
      'X8-BATCH',
      'ORGANIC',
      'apiary',
      '2026-06-25',
      '2027-06-25',
      'AUD-X8',
      'hash-cert-x8'
    );

    const key = '\u0000ev\u0000X8-BATCH\u0000cert\u0000X8-CERT\u0000';
    const originalStored = state.get(key);
    const originalWrites = stats.writes;

    let error = null;

    try {
      await call('certX', 'RevokeCertificate', 'X8-CERT', 'X8-BATCH');
    } catch (e) {
      error = e.message;
    }

    const storedAfterAttempt = state.get(key);
    const certificateAfterAttempt = JSON.parse(storedAfterAttempt);

    return (
      error !== null &&
      error.startsWith('ACCESS_DENIED: only the issuer can revoke') &&
      stats.writes === originalWrites &&
      storedAfterAttempt === originalStored &&
      originalStored === JSON.stringify(first) &&
      certificateAfterAttempt.certStatus === 'VALID'
    );
  }
);
await expectFail('N23 Unreadable certificate expiry rejected', 'cert', 'INVALID', ...certify('C23', 'B30', 'not-a-date'));

  // ---- AUDIT SECURITY TESTS ----

  // X1: Negative batch quantity must be rejected without changing ledger state
  await expectOk(
    'X1 Negative batch quantity rejected without ledger modification',
    async () => {
      const writesBefore = stats.writes;
      const sizeBefore = state.size;
      let error = null;

      try {
        await call(
          'prod',
          'CreateBatch',
          'X1-NEG',
          'AP-99',
          'Beja',
          '2026-06-15',
          'thyme',
          -5,
          'audit test'
        );
      } catch (e) {
        error = e.message;
      }

      return (
        error !== null &&
        error.startsWith('INVALID') &&
        stats.writes === writesBefore &&
        state.size === sizeBefore
      );
    }
  );
    await expectOk('T22 Split of 0.3 kg into 0.1 + 0.2 empties the batch exactly', async () => {
    await batchAtPackager('B34', 0.3);
    await labTest('LT34', 'B34', 'PASS');
    await call('pack', ...packageLot('L34a', 'B34', 0.1));
    await call('pack', ...packageLot('L34b', 'B34', 0.2));
    const { asset } = await call('cons', 'GetProvenance', 'B34');
    return asset.remainingKg === 0 && asset.status === 'PACKAGED';
  });
  await expectOk('T23 New PASS keeps a fully packaged batch PACKAGED', async () => {
    await labTest('LT16-AGAIN', 'B16', 'PASS');
    return (await call('cons', 'GetProvenance', 'B16')).asset.status === 'PACKAGED';
  });

  // ---- Certification rules ----
  await batchAtPackager('B35');
  await expectFail('N24 Untested batch cannot be certified', 'cert', 'BLOCKED', ...certify('C35a', 'B35'));
  await labTest('LT35', 'B35', 'FAIL');
  await expectFail('N25 Batch that failed its lab test cannot be certified', 'cert', 'BLOCKED', ...certify('C35b', 'B35'));

  await publish('v2026-2', 'SUSPENDED');
  await expectOk('T24 Certificate stays valid after its issuer is suspended', async () => (await verify('L16')).trusted === true);
  await expectFail('N26 Suspended body cannot issue new certificates', 'cert', 'NOT_APPROVED', ...certify('C30', 'B30'));
  await publish('v2026-3', 'APPROVED');

  // ---- Assets in transit ----
  await batchAtPackager('B36');
  await labTest('LT36', 'B36', 'PASS');
  await call('pack', 'DispatchTransfer', 'B36', 'collect1', 10, 'DSP-T36');
  await expectFail('N27 Batch in transit cannot be packaged', 'pack', 'PENDING', ...packageLot('L36', 'B36', 5));

  await call('pack', 'DispatchTransfer', 'L16', 'wrong-name', 10, 'DSP-T16');
  await expectFail('N28 Only the sender can cancel a transfer', 'col', 'ACCESS_DENIED', 'CancelTransfer', 'L16', 'not mine');
  await expectOk('T25 Sender cancels a mistaken transfer and dispatches again', async () => {
    await call('pack', 'CancelTransfer', 'L16', 'wrong receiver name');
    const a = await call('pack', 'DispatchTransfer', 'L16', 'collect1', 10, 'DSP-T16b');
    const { events } = await call('cons', 'GetProvenance', 'L16');
    return a.pendingReceiver === 'collect1' && events.some(e => e.kind === 'cancellation');
  });

  await inspect('I16', 'L16', 'false', 'true');
  await expectFail('N29 Asset recalled in transit cannot be accepted', 'col', 'BLOCKED', 'ConfirmReceipt', 'L16', 10, 'true');
  await expectOk('T26 Asset recalled in transit can be refused', async () => {
    const a = await call('col', 'ConfirmReceipt', 'L16', 0, 'false');
    return a.owner === 'packager1' && a.pendingReceiver === null && a.status === 'WITHDRAWN';
  });

  // ---- Roles on the two-organisation network ----
  const bodies = JSON.stringify([{ id: 'org2-cert', scope: ['ORGANIC'], status: 'APPROVED' }]);
  const testAs = (testId) => ['RecordLabTest', testId, 'B40', 'S40', '2026-07-02', '{}', 'PASS', 'hash'];
  await expectOk('T27 Full flow works when each user has the right role', async () => {
    await call('prodOrg1', ...createBatch('B40'));
    await call('prodOrg1', 'DispatchTransfer', 'B40', 'org1-packager', 10, 'DSP-40');
    await call('packOrg1', 'ConfirmReceipt', 'B40', 10, 'true');
    await call('labOrg2', ...testAs('LT40'));
    await call('ctabOrg2', 'PublishApprovedBodies', 'v2026-4', bodies, 'CTAB-LIST-2026');
    await call('certOrg2', ...certify('C40', 'B40'));
    await call('packOrg1', ...packageLot('L40', 'B40', 10));
    return (await verify('L40')).trusted === true;
  });
  await expectFail('N30 Laboratory cannot issue a certificate', 'labOrg2', 'ACCESS_DENIED', ...certify('C41', 'B40'));
  await expectFail('N31 Certifier cannot approve itself in the CTAB list', 'certOrg2', 'ACCESS_DENIED', 'PublishApprovedBodies', 'v-fake', bodies, 'fake');
  await expectFail('N32 Certifier cannot record a lab test', 'certOrg2', 'ACCESS_DENIED', ...testAs('LT42'));
  await expectFail('N33 User without a role is refused', 'noRoleOrg2', 'ACCESS_DENIED', ...testAs('LT43'));
  await expectFail('N34 Org1 user cannot claim to be a laboratory', 'fakeLabOrg1', 'ACCESS_DENIED', ...testAs('LT44'));
  await expectFail('N35 Producer cannot package a lot', 'prodOrg1', 'ACCESS_DENIED', ...packageLot('L41', 'B40', 1));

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
