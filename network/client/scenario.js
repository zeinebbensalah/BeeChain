'use strict';
// The honey journey and the main attacks, on the real network with real certificates
const { user, submit, read, reason, close, save } = require('./fabric');
const results = [], run = Date.now().toString(36);
const id = x => `${x}-${run}`;
async function ok(name, fn) { let pass = false, note = 'ok'; try { pass = (await fn()) !== false; if (!pass) note = 'unexpected result'; } catch (e) { note = reason(e); } add(name, pass, note); }
async function refused(name, code, fn) { let pass = false, note = 'accepted'; try { await fn(); } catch (e) { note = reason(e); pass = note.includes(code); } add(name, pass, note); }
function add(name, pass, note) { results.push({ name, pass, note }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ' -> ' + note}`); }

(async () => {
  const me = {}; for (const u of ['collection', 'packager', 'cert', 'retailer']) me[u] = await read(u, 'GetMyId');
  const today = new Date().toISOString().slice(0, 10), next = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
  const B = id('B'), L = id('عسل');
  const pass = (t, b, s = 'PASS') => submit('lab', 'RecordLabTest', id(t), b, 'S1', today, '{"moisture":17.8}', s, 'hash');
  const publish = u => submit(u, 'PublishApprovedBodies', id('v'), JSON.stringify([{ id: me.cert, scope: ['ORGANIC'], status: 'APPROVED' }]), 'CTAB-LIST');
  const certify = (u, c, b) => submit(u, 'IssueCertificate', id(c), b, 'ORGANIC', 'apiary', today, next, 'AUD', 'hash');
  const lot = (l, b, used, kg) => ['PackageLot', l, JSON.stringify([{ batchId: b, usedKg: used }]), today, kg, 'Thyme honey'];
  const batch = (b, kg = 100) => submit('producer', 'CreateBatch', b, 'AP-07', 'Beja', today, 'thyme', kg, 'x');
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
  await ok('R17 Both organizations hold the same data', async () => JSON.stringify(await read('retailer', 'GetProvenance', L)) === JSON.stringify(await read('lab', 'GetProvenance', L)));
  await ok('R18 Later lab FAIL removes trust', async () => { await pass('T4', L, 'FAIL'); return (await read('consumer', 'VerifyProduct', L)).trusted === false; });
  await ok('R19 Recall of the batch reaches the lot (Arabic ID)', async () => { await submit('insspa', 'RecordInspection', id('I1'), B, 'adulteration', 'false', 'true'); return (await read('consumer', 'VerifyProduct', L)).status === 'WITHDRAWN'; });
  await refused('R20 Recalled lot cannot be dispatched', 'BLOCKED', () => submit('packager', 'DispatchTransfer', L, me.retailer, 85, 'DSP'));

  const n = results.filter(r => r.pass).length;
  save('scenario.json', { date: new Date().toISOString(), pass: n, total: results.length, results });
  console.log(`\n${n}/${results.length} passed on the real network`); close(); process.exitCode = n === results.length ? 0 : 1;
})();
