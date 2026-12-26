'use strict';
// The honey journey and the main attacks, on the real network with real certificates
const { user, submit, read, reason, close, save } = require('./fabric');
const results = [], run = Date.now().toString(36);
const id = x => `${x}-${run}`;
const print = x => require('crypto').createHash('sha256').update(id(x)).digest('hex'); // fingerprint of a document
async function ok(name, fn) { let pass = false, note = 'ok'; try { pass = (await fn()) !== false; if (!pass) note = 'unexpected result'; } catch (e) { note = reason(e); } add(name, pass, note); }
async function refused(name, code, fn) { let pass = false, note = 'accepted'; try { await fn(); } catch (e) { note = reason(e); pass = note.includes(code); } add(name, pass, note); }
function add(name, pass, note) { results.push({ name, pass, note }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ' -> ' + note}`); }

(async () => {
  const me = {}; for (const u of ['collection', 'packager', 'cert', 'retailer', 'producer2']) me[u] = await read(u, 'GetMyId');
  const today = new Date().toISOString().slice(0, 10), next = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
  const B = id('B'), L = id('عسل');
  const pass = (t, b, s = 'PASS', lab = 'lab') => submit(lab, 'RecordLabTest', id(t), b, 'S1', today, '{"moisture":17.8,"HMF":12}', s, print(t));
  const publish = (u, status = 'APPROVED') => submit(u, 'PublishApprovedBodies', id('v'), JSON.stringify([{ id: me.cert, scope: ['ORGANIC'], status }]), 'CTAB-LIST');
  const certify = (u, c, b) => submit(u, 'IssueCertificate', id(c), b, 'ORGANIC', 'apiary', today, next, 'AUD', print(c));
  const lot = (l, b, used, kg, reason = '') => ['PackageLot', l, JSON.stringify([{ batchId: b, usedKg: used }]), today, kg, 'Thyme honey', reason];
  const batch = (b, kg = 100, date = today) => submit('producer', 'CreateBatch', b, 'AP-07', 'Beja', date, 'thyme', kg, 'x');
  const move = async (b, from, to, kg) => { await submit(from, 'DispatchTransfer', b, me[to], kg, 'DSP'); await submit(to, 'ConfirmReceipt', b, kg, 'true'); };

  await ok('R1 Producer creates a batch', () => batch(B));
  await ok('R2 Transfer to the collection center', () => move(B, 'producer', 'collection', 100));
  await refused('R3 Untested batch cannot be certified', 'BLOCKED', async () => { await publish('ctab'); await certify('cert', 'C0', B); });
  await ok('R4 Laboratory records PASS', () => pass('T1', B));
  await ok('R5 Approved body certifies', () => certify('cert', 'C1', B));
  await ok('R6 Transfer to the packager', () => move(B, 'collection', 'packager', 100));
  await refused('R7 Dilution refused (120 kg from 100 kg)', 'MASS_BALANCE', () => submit('packager', ...lot(L, B, 100, 120)));
  await ok('R8 Packager creates the lot', () => submit('packager', ...lot(L, B, 90, 85)));
  await ok('R9 Consumer sees trusted = true', async () => (await read('consumer', 'VerifyProduct', L)).trusted === true);

  await refused('R10 Laboratory cannot certify', 'ACCESS_DENIED', () => certify('lab', 'C2', B));
  await refused('R11 Certifier cannot edit the CTAB list', 'ACCESS_DENIED', () => publish('cert'));
  await refused('R12 Certifier cannot record a lab test', 'ACCESS_DENIED', () => submit('cert', 'RecordLabTest', id('T2'), B, 'S', today, '{}', 'PASS', 'h'));
  await refused('R13 User without a role is refused', 'ACCESS_DENIED', () => submit('norole', 'RecordLabTest', id('T3'), B, 'S', today, '{}', 'PASS', 'h'));
  await refused('R14 Consumer cannot write', 'ACCESS_DENIED', () => submit('consumer', 'CreateBatch', id('X'), 'AP', 'Beja', today, 'thyme', 1, ''));

  await refused('R15 One organization alone cannot approve a transaction', 'ENDORSEMENT_POLICY_FAILURE', async () => {
    const tx = await user('producer').contract.newProposal('CreateBatch', { arguments: [id('ALONE'), 'AP', 'Beja', today, 'thyme', '5', ''], endorsingOrganizations: ['Org1MSP'] }).endorse();
    const status = await (await tx.submit()).getStatus();
    if (!status.successful) throw new Error(status.code === 10 ? 'ENDORSEMENT_POLICY_FAILURE' : `code ${status.code}`);
  });
  await ok('R16 Same stock used twice at the same time: only one lot is created', async () => {
    const calls = ['A', 'Z'].map(x => submit('packager', ...lot(id('L' + x), B, 10, 10)));
    const done = await Promise.allSettled(calls);
    const failed = done.filter(d => d.status === 'rejected');
    return failed.length === 1 && failed[0].reason.code === 11; // 11 = MVCC_READ_CONFLICT
  });
  await ok('R17 Both organizations hold the same data', async () => JSON.stringify(await read('packager', 'GetProvenance', L)) === JSON.stringify(await read('insspa', 'GetProvenance', L)));
  await ok('R18 Later lab FAIL removes trust', async () => { await pass('T4', L, 'FAIL'); return (await read('consumer', 'VerifyProduct', L)).trusted === false; });
  await ok('R19 Recall of the batch reaches the lot (Arabic ID)', async () => { await submit('insspa', 'RecordInspection', id('I1'), B, 'adulteration', 'false', 'true'); return (await read('consumer', 'VerifyProduct', L)).status === 'WITHDRAWN'; });
  await refused('R20 Recalled lot cannot be dispatched', 'BLOCKED', () => submit('packager', 'DispatchTransfer', L, me.retailer, 85, 'DSP'));
  await refused('R21 Batch ID sent as a list is refused (no double use of stock)', 'INVALID', () => submit('packager', 'PackageLot', id('LX'), JSON.stringify([{ batchId: [B], usedKg: 1 }]), today, 1, 'x', ''));
  await refused('R22 Recall flag TRUE is refused, not read as no recall', 'INVALID', () => submit('insspa', 'RecordInspection', id('I9'), B, 'x', 'false', 'TRUE'));
  await refused('R23 Withdrawn batch cannot be certified', 'BLOCKED', () => certify('cert', 'C9', B));

  // Remaining risks, now corrected
  const B2 = id('B2'), LA = id('LP'), LB = id('LQ'), status = async x => (await read('insspa', 'GetProvenance', x)).asset.status;
  await refused('R24 User of Org2 with a laboratory badge is refused', 'ACCESS_DENIED', () => pass('T5', B, 'PASS', 'fakelab'));
  await refused('R25 Harvest date in the future refused', 'INVALID', () => batch(id('BF'), 1, next));
  await batch(B2); await move(B2, 'producer', 'packager', 100); await pass('T6', B2, 'FAIL'); await pass('T7', B2);
  await refused('R26 After a FAIL, one laboratory alone is not enough', 'BLOCKED', () => certify('cert', 'C6', B2));
  await ok('R27 A second laboratory confirms: the batch can be certified', async () => { await pass('T8', B2, 'PASS', 'lab2'); await certify('cert', 'C7', B2); });
  await refused('R28 Laboratory report used twice refused', 'EXISTS', () => submit('lab', 'RecordLabTest', id('T9'), B2, 'S1', today, '{"moisture":17.8,"HMF":12}', 'PASS', print('T8')));
  await refused('R29 Empty laboratory result refused', 'INVALID', () => submit('lab', 'RecordLabTest', id('T9'), B2, 'S1', today, '{}', 'PASS', print('T9')));
  await refused('R30 Unexplained packing loss refused', 'LOSS', () => submit('packager', ...lot(LA, B2, 40, 30)));
  await ok('R31 Explained packing loss accepted', async () => (await submit('packager', ...lot(LA, B2, 40, 30, 'broken drum'))).lossKg === 10);
  await submit('packager', ...lot(LB, B2, 40, 40));
  await ok('R32 Consumer is warned about a suspended certifier', async () => { await publish('ctab', 'SUSPENDED'); const v = await read('consumer', 'VerifyProduct', LB); await publish('ctab'); return v.trusted && v.warnings.length === 1; });
  await ok('R33 Consumer does not see quantities', async () => !/Kg/.test(JSON.stringify(await read('consumer', 'VerifyProduct', LB))));
  await ok('R34 Recall of a lot reaches its batch and the other lot', async () => { await submit('insspa', 'RecordInspection', id('I2'), LA, 'x', 'false', 'true'); return await status(B2) === 'WITHDRAWN' && await status(LB) === 'WITHDRAWN'; });
  await ok('R35 INSSPA lifts a mistaken recall', async () => { await submit('insspa', 'LiftRecall', LA, id('I2'), 'wrong lot'); return await status(B2) === 'TESTED' && (await read('consumer', 'VerifyProduct', LB)).trusted; });
  await ok('R36 A colleague takes over an asset with the approval of INSSPA', async () => {
    const T = id('BT'); await batch(T, 5); await submit('producer2', 'RequestTakeover', T, 'producer has left');
    return (await submit('insspa', 'DecideTakeover', T, me.producer2, 'true')).owner === me.producer2;
  });
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10), B3 = id('B3');
  await batch(B3);
  await refused('R37 Sample taken before the harvest refused', 'DATE_ORDER', () => submit('lab', 'RecordLabTest', id('T10'), B3, 'S1', yesterday, '{"moisture":17.8,"HMF":12}', 'PASS', print('T10')));
  await move(B3, 'producer', 'packager', 100); await pass('T11', B3);
  await refused('R38 Packaging before the harvest refused', 'DATE_ORDER', () => submit('packager', 'PackageLot', id('LD'), JSON.stringify([{ batchId: B3, usedKg: 10 }]), yesterday, 10, 'x', ''));
  const result = (data, hash) => submit('lab', 'RecordLabTest', id('T12'), B3, 'S1', today, data, 'PASS', hash);
  await refused('R39 PASS without moisture or HMF refused', 'a PASS needs moisture and HMF', () => result('{"note":1}', print('T12')));
  await refused('R40 PASS above the honey limits refused', 'LAB_LIMIT', () => result('{"moisture":25,"HMF":12}', print('T12')));
  await refused('R41 Report fingerprint "hash" refused', 'reportHash must be', () => result('{"moisture":17.8,"HMF":12}', 'hash'));
  await refused('R42 HTML code as honey type refused', 'honeyType must not contain', () => submit('producer', 'CreateBatch', id('BH'), 'AP', 'Beja', today, '<b>hello</b>', 1, 'x'));

  const n = results.filter(r => r.pass).length;
  save('scenario.json', { date: new Date().toISOString(), pass: n, total: results.length, results });
  console.log(`\n${n}/${results.length} passed on the real network`); close(); process.exitCode = n === results.length ? 0 : 1;
})();
