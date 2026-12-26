'use strict';
const { Contract } = require('fabric-contract-api');

// MSP identifiers that map to the participant roles of BeeChain
const ROLE = {
  PRODUCER: 'ProducerMSP', COLLECTION: 'CollectionMSP', LAB: 'LabMSP',
  CERT: 'CertBodyMSP', CTAB: 'CTABMSP', PACKAGER: 'PackagerMSP',
  LOGISTICS: 'LogisticsMSP', RETAILER: 'RetailerMSP', INSSPA: 'INSSPAMSP',
};
const HOLDERS = [ROLE.PRODUCER, ROLE.COLLECTION, ROLE.PACKAGER, ROLE.LOGISTICS, ROLE.RETAILER];

// The supply-chain companies share Org1, so each user certificate there also carries the attribute "beechain.role".
// The laboratories, the certifiers, CTAB and INSSPA each have their own organization: no administrator can create two of them.
const SHARED_ORG = {
  Org1MSP: { producer: ROLE.PRODUCER, collection: ROLE.COLLECTION, packager: ROLE.PACKAGER, logistics: ROLE.LOGISTICS, retailer: ROLE.RETAILER },
};
const MAX_LOSS = 0.10; // packing loss above 10% of the honey used must be explained
// General limits of the Codex honey standard. A PASS needs both measurements, within these limits.
const MAX_MOISTURE = 20; // %
const MAX_HMF = 40; // mg/kg

class BeeChain extends Contract {
  // ---------- helpers ----------
  _role(ctx) {
    const msp = ctx.clientIdentity.getMSPID();
    // Dedicated organization: it has one role. Shared organization: the role comes from the user's certificate.
    const shared = SHARED_ORG[msp];
    return shared ? shared[ctx.clientIdentity.getAttributeValue('beechain.role')] : msp;
  }
  _need(ctx, ...roles) {
    const role = this._role(ctx);
    if (!roles.includes(role)) throw new Error(`ACCESS_DENIED: ${ctx.clientIdentity.getMSPID()} user with role ${role || 'none'} cannot perform this action`);
    return role;
  }
  _ts(ctx) { return new Date(ctx.stub.getTxTimestamp().seconds.low * 1000).toISOString(); }
  async _get(ctx, key) {
    const b = await ctx.stub.getState(key);
    return b && b.length ? JSON.parse(b.toString()) : null;
  }
  async _put(ctx, key, obj) { await ctx.stub.putState(key, Buffer.from(JSON.stringify(obj))); }
  async _asset(ctx, id) {
    const a = (await this._get(ctx, `batch:${id}`)) || (await this._get(ctx, `lot:${id}`));
    if (!a) throw new Error(`NOT_FOUND: asset ${id}`);
    return a;
  }
  async _save(ctx, a) { await this._put(ctx, `${a.type}:${a.id}`, a); }
  async _event(ctx, assetId, kind, id, data) {
    this._text(id, `${kind} ID`);
    const k = ctx.stub.createCompositeKey('ev', [assetId, kind, id]);
    if (await this._get(ctx, k)) throw new Error(`EXISTS: ${kind} ${id}`);
    // The contract numbers the events of each asset. The order does not depend on the clock of the sender.
    const seq = ((await this._get(ctx, `seq:${assetId}`)) || 0) + 1;
    await this._put(ctx, `seq:${assetId}`, seq);
    const rec = { kind, id, assetId, seq, by: ctx.clientIdentity.getID(), msp: ctx.clientIdentity.getMSPID(), at: this._ts(ctx), ...data };
    await this._put(ctx, k, rec);
    ctx.stub.setEvent(kind, Buffer.from(JSON.stringify({ assetId, id })));
    return rec;
  }
  async _events(ctx, assetId) {
    const it = await ctx.stub.getStateByPartialCompositeKey('ev', [assetId]);
    const out = [];
    for (;;) {
      const r = await it.next();
      if (r.value && r.value.value.length) out.push(JSON.parse(r.value.value.toString()));
      if (r.done) { await it.close(); return out.sort((x, y) => x.seq - y.seq); }
    }
  }
  // Every lot made from a batch, found with the index written by PackageLot
  async _lotsOf(ctx, batchId) {
    const it = await ctx.stub.getStateByPartialCompositeKey('lotof', [batchId]);
    const out = [];
    for (;;) {
      const r = await it.next();
      if (r.value && r.value.value.length) out.push(JSON.parse(r.value.value.toString()).lotId);
      if (r.done) { await it.close(); return out; }
    }
  }
  // Quantities are kept to the gram, so decimal sums such as 0.1 + 0.2 stay exact
  _kg(n) { return Math.round(n * 1000) / 1000; }
  _num(v, name) {
    const n = this._kg(Number(v));
    if (!Number.isFinite(n) || n <= 0) throw new Error(`INVALID: ${name} must be a number > 0`);
    return n;
  }
  _text(v, name) { if (!v || !String(v).trim()) throw new Error(`INVALID: ${name} is required`); }
  // Descriptions shown to the public: required, and without < or >, so they cannot hold HTML code
  _plain(v, name) {
    this._text(v, name);
    if (/[<>]/.test(v)) throw new Error(`INVALID: ${name} must not contain < or >`);
  }
  // Fingerprint of a document. Lowercase only, so the same report cannot be written in two ways.
  _hash(v, name) { if (!/^[0-9a-f]{64}$/.test(v)) throw new Error(`INVALID: ${name} must be a SHA-256 fingerprint (64 characters, 0-9 and a-f)`); }
  // Only true/false (boolean or exact text) are accepted; anything else would silently count as false
  _bool(v, name) {
    if (v === true || v === 'true') return true;
    if (v === false || v === 'false') return false;
    throw new Error(`INVALID: ${name} must be true or false`);
  }
  // Accepts only real calendar dates written YYYY-MM-DD (2026-02-31 is refused)
  _date(v, name) {
    const d = new Date(`${v}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
      throw new Error(`INVALID: ${name} must be a real date (YYYY-MM-DD)`);
    }
  }
  // Same, and not in the future. "Today" is the date in Tunisia (UTC+1).
  _pastDate(ctx, v, name) {
    this._date(v, name);
    const today = new Date(new Date(this._ts(ctx)).getTime() + 3600000).toISOString().slice(0, 10);
    if (v > today) throw new Error(`INVALID: ${name} is in the future`);
  }
  // The dates must follow the life of the honey (YYYY-MM-DD texts compare like dates)
  _notBefore(v, name, first, firstName) {
    if (first && v < first) throw new Error(`DATE_ORDER: ${name} ${v} is before ${firstName} ${first}`);
  }
  _json(v, name) { try { return JSON.parse(v); } catch (e) { throw new Error(`INVALID: ${name} is not valid JSON`); } }
  // Batches and lots share one ID space, because evidence is stored by asset ID
  async _newAssetId(ctx, id, name) {
    this._text(id, name);
    for (const type of ['batch', 'lot']) {
      if (await this._get(ctx, `${type}:${id}`)) throw new Error(`EXISTS: ${type} ${id}`);
    }
  }

  // Laboratory verdict. Without any FAIL, one PASS is enough.
  // After a FAIL, two different laboratories must record a PASS: one laboratory alone cannot erase a bad result.
  _labOk(events, ifNone) {
    const tests = events.filter(e => e.kind === 'labtest');
    if (tests.length === 0) return ifNone;
    const lastFail = tests.map(e => e.status).lastIndexOf('FAIL');
    if (lastFail === -1) return true;
    return new Set(tests.slice(lastFail + 1).map(e => e.by)).size >= 2;
  }
  // The latest inspection counts. A product that was never inspected is not penalized.
  _inspectionOk(events) {
    const list = events.filter(e => e.kind === 'inspection');
    return list.length === 0 || list[list.length - 1].compliant;
  }
  // While an asset is recalled it stays WITHDRAWN; the status to restore is kept aside
  _setStatus(a, status) { if (a.recalls && a.recalls.length) a.statusBefore = status; else a.status = status; }

  // ---------- 1. Producer: create the original batch ----------
  async CreateBatch(ctx, batchId, apiaryId, location, harvestDate, honeyType, quantityKg, details) {
    const role = this._need(ctx, ROLE.PRODUCER);
    await this._newAssetId(ctx, batchId, 'batchId');
    this._plain(apiaryId, 'apiaryId');
    this._plain(location, 'location');
    this._plain(honeyType, 'honeyType');
    this._pastDate(ctx, harvestDate, 'harvestDate');
    const q = this._num(quantityKg, 'quantityKg');
    const batch = { type: 'batch', id: batchId, producerId: ctx.clientIdentity.getID(), apiaryId, location,
      harvestDate, honeyType, quantityKg: q, remainingKg: q, details, owner: ctx.clientIdentity.getID(),
      holder: { msp: ctx.clientIdentity.getMSPID(), role }, pendingReceiver: null, status: 'CREATED', createdAt: this._ts(ctx) };
    await this._save(ctx, batch);
    ctx.stub.setEvent('BatchCreated', Buffer.from(batchId));
    return batch;
  }

  // ---------- 2. Custody transfer (two steps: dispatch / receipt) ----------

async DispatchTransfer(ctx, assetId, receiverId, quantityKg, dispatchRef) {
  this._need(ctx, ...HOLDERS);

  const a = await this._asset(ctx, assetId);
  const me = ctx.clientIdentity.getID();

  if (a.owner !== me) {
    throw new Error('ACCESS_DENIED: caller is not the current custodian');
  }

  if (a.status === 'WITHDRAWN') {
    throw new Error('BLOCKED: asset withdrawn/recalled');
  }

  if (a.pendingReceiver) {
    throw new Error('PENDING: a transfer is already awaiting receipt');
  }

  if (!receiverId || !String(receiverId).trim()) {
    throw new Error('INVALID: receiverId is required');
  }

  if (receiverId === me) {
    throw new Error('INVALID: cannot transfer asset to yourself');
  }

  if (!dispatchRef || !String(dispatchRef).trim()) {
    throw new Error('INVALID: dispatchRef is required');
  }

  const q = this._num(quantityKg, 'quantityKg');
  const remaining = Number(a.remainingKg);

  if (!Number.isFinite(remaining) || remaining <= 0) {
    throw new Error('INVALID: asset has no available stock');
  }

  if (q <= 0) {
    throw new Error('INVALID: transfer quantity must be positive');
  }

  if (Math.abs(q - remaining) > 1e-9) {
    throw new Error('INVALID: transfer must cover the full remaining asset quantity');
  }

  a.pendingReceiver = receiverId;
  a.pendingQty = q;
  a.pendingRef = dispatchRef;

  await this._save(ctx, a);

  return a;
}

// The sender can take back a dispatch that nobody has answered yet (for example a wrong receiver ID)
async CancelTransfer(ctx, assetId, reason) {
  this._need(ctx, ...HOLDERS);
  this._text(reason, 'reason');

  const a = await this._asset(ctx, assetId);

  if (a.owner !== ctx.clientIdentity.getID()) {
    throw new Error('ACCESS_DENIED: only the sender can cancel the transfer');
  }

  if (!a.pendingReceiver) {
    throw new Error('INVALID: no transfer is awaiting receipt');
  }

  await this._event(ctx, assetId, 'cancellation', ctx.stub.getTxID(),
    { to: a.pendingReceiver, sentKg: a.pendingQty, dispatchRef: a.pendingRef, reason });

  a.pendingReceiver = null;
  a.pendingQty = null;
  a.pendingRef = null;

  await this._save(ctx, a);

  return a;
}

async ConfirmReceipt(ctx, assetId, receivedKg, accept) {
  const role = this._need(ctx, ...HOLDERS);

  const a = await this._asset(ctx, assetId);
  const me = ctx.clientIdentity.getID();

  if (a.pendingReceiver !== me) {
    throw new Error('ACCESS_DENIED: caller is not the designated receiver');
  }

  const decision = String(accept);

  if (decision !== 'true' && decision !== 'false') {
    throw new Error('INVALID: accept must be true or false');
  }

  const ok = decision === 'true';

  // A recalled asset can only be refused, which returns it to the sender
  if (ok && a.status === 'WITHDRAWN') {
    throw new Error('BLOCKED: asset withdrawn/recalled, it can only be refused');
  }

  const sent = Number(a.pendingQty);
  const received = Number(receivedKg);

  if (!Number.isFinite(sent) || sent <= 0) {
    throw new Error('INVALID: dispatched quantity is invalid');
  }

  if (!Number.isFinite(received) || received < 0) {
    throw new Error('INVALID: received quantity must be non-negative');
  }

  if (received > sent) {
    throw new Error('INVALID: received quantity exceeds dispatched quantity');
  }

  if (ok && Math.abs(received - sent) > 1e-9) {
    throw new Error('INVALID: accepted quantity must match dispatched quantity');
  }

  const from = a.owner;
  const to = a.pendingReceiver;

  await this._event(
    ctx,
    assetId,
    'transfer',
    ctx.stub.getTxID(),
    {
      from,
      to,
      sentKg: sent,
      receivedKg: received,
      dispatchRef: a.pendingRef,
      accepted: ok
    }
  );

  if (ok) {
    a.owner = to;
    a.holder = { msp: ctx.clientIdentity.getMSPID(), role };
    a.claim = null;

    if (a.type === 'batch' && a.status === 'CREATED') {
      a.status = 'COLLECTED';
    }
  }

  a.pendingReceiver = null;
  a.pendingQty = null;
  a.pendingRef = null;

  await this._save(ctx, a);

  return a;
}


  // If the person who holds an asset is no longer available, a colleague (same organization and role) can ask
  // to take it over. INSSPA must approve, and both steps stay in the history.
  async RequestTakeover(ctx, assetId, reason) {
    const role = this._need(ctx, ...HOLDERS);
    this._text(reason, 'reason');
    const a = await this._asset(ctx, assetId);
    const me = ctx.clientIdentity.getID();
    if (a.owner === me || a.pendingReceiver === me) throw new Error('INVALID: caller already holds or is receiving this asset');
    if (a.holder.msp !== ctx.clientIdentity.getMSPID() || a.holder.role !== role) {
      throw new Error('ACCESS_DENIED: only a colleague with the same organization and role can take over');
    }
    await this._event(ctx, assetId, 'takeover-request', ctx.stub.getTxID(), { from: a.owner, reason });
    a.claim = me;
    await this._save(ctx, a);
    return a;
  }
  async DecideTakeover(ctx, assetId, claimantId, approve) {
    this._need(ctx, ROLE.INSSPA);
    const accepted = this._bool(approve, 'approve');
    const a = await this._asset(ctx, assetId);
    if (!a.claim || a.claim !== claimantId) throw new Error('NOT_FOUND: no takeover request from this person');
    await this._event(ctx, assetId, 'takeover', ctx.stub.getTxID(), { from: a.owner, to: claimantId, accepted });
    if (accepted) a.owner = claimantId;
    a.claim = null;
    await this._save(ctx, a);
    return a;
  }

  // ---------- 3. Laboratory ----------
  async RecordLabTest(ctx, testId, assetId, sampleId, samplingDate, resultsJson, status, reportHash) {
    this._need(ctx, ROLE.LAB);
    const a = await this._asset(ctx, assetId);
    if (!['PASS', 'FAIL'].includes(status)) throw new Error('INVALID: status must be PASS or FAIL');
    this._pastDate(ctx, samplingDate, 'samplingDate');
    if (a.type === 'batch') this._notBefore(samplingDate, 'samplingDate', a.harvestDate, 'harvestDate');
    else this._notBefore(samplingDate, 'samplingDate', a.packagingDate, 'packagingDate');
    const results = this._json(resultsJson, 'results');
    const filled = v => v !== null && String(v).trim() !== '';
    if (!results || typeof results !== 'object' || Array.isArray(results) || !Object.keys(results).length || !Object.values(results).every(filled)) {
      throw new Error('INVALID: at least one laboratory measurement is required, and none may be empty');
    }
    if (status === 'PASS') {
      const { moisture, HMF } = results;
      if (typeof moisture !== 'number' || typeof HMF !== 'number' || moisture <= 0 || HMF < 0) {
        throw new Error('INVALID: a PASS needs moisture and HMF, written as numbers');
      }
      if (moisture > MAX_MOISTURE || HMF > MAX_HMF) {
        throw new Error(`LAB_LIMIT: a PASS needs moisture up to ${MAX_MOISTURE}% and HMF up to ${MAX_HMF} mg/kg`);
      }
    }
    // One report proves one test: its hash cannot be used again
    this._hash(reportHash, 'reportHash');
    if (await this._get(ctx, `report:${reportHash}`)) throw new Error('EXISTS: this laboratory report was already used');
    const events = await this._events(ctx, assetId);
    const rec = await this._event(ctx, assetId, 'labtest', testId, { sampleId, samplingDate, results, status, reportHash });
    await this._put(ctx, `report:${reportHash}`, { assetId, testId });
    if (a.type === 'batch') {
      // Date of the first good sample since the last FAIL: honey cannot be packaged before it
      a.sampledOn = status === 'FAIL' ? null : a.sampledOn || samplingDate;
      // An empty batch that passes again stays PACKAGED
      if (!this._labOk([...events, rec], false)) this._setStatus(a, 'FAILED_TEST');
      else this._setStatus(a, a.remainingKg > 0 ? 'TESTED' : 'PACKAGED');
      await this._save(ctx, a);
    }
    return rec;
  }

  // ---------- 4. CTAB list and certification ----------
  async PublishApprovedBodies(ctx, version, bodiesJson, officialRef) {
    this._need(ctx, ROLE.CTAB);
    this._text(version, 'version');
    const bodies = this._json(bodiesJson, 'bodies'); // [{id, scope, status}]
    const text = v => typeof v === 'string' && v.trim() !== '';
    const valid = b => b && text(b.id) && Array.isArray(b.scope) && b.scope.length > 0 && b.scope.every(text) && ['APPROVED', 'SUSPENDED'].includes(b.status);
    if (!Array.isArray(bodies) || !bodies.every(valid)) {
      throw new Error('INVALID: each body needs an id, a scope list and the status APPROVED or SUSPENDED');
    }
    if (new Set(bodies.map(b => b.id)).size !== bodies.length) throw new Error('INVALID: a body appears twice in the list');
    const list = { version, bodies, officialRef, publishedBy: ctx.clientIdentity.getID(), at: this._ts(ctx) };
    await this._put(ctx, 'ctab:current', list);
    return list;
  }
  async IssueCertificate(ctx, certId, assetId, scheme, scope, issueDate, expiryDate, auditRef, certHash) {
    this._need(ctx, ROLE.CERT);
    const a = await this._asset(ctx, assetId);
    if (a.status === 'WITHDRAWN') throw new Error('BLOCKED: asset is withdrawn by a recall');
    const list = await this._get(ctx, 'ctab:current');
    if (!list) throw new Error('NO_CTAB_LIST: no approved-bodies list published');
    const me = ctx.clientIdentity.getID();
    const ok = list.bodies.find(b => b.id === me && b.status === 'APPROVED' && b.scope.includes(scheme));
    if (!ok) throw new Error('NOT_APPROVED: certification body not approved by CTAB for this scheme');
    this._date(issueDate, 'issueDate');
    this._date(expiryDate, 'expiryDate');
    if (new Date(expiryDate) <= new Date(issueDate)) throw new Error('INVALID: expiry must follow issue date');
    this._hash(certHash, 'certHash');
    // A batch must have passed its laboratory tests; a lot must not have failed its own test
    const events = await this._events(ctx, assetId);
    if (!this._labOk(events, a.type === 'lot')) {
      throw new Error('BLOCKED: the laboratory results do not allow a certificate');
    }
    return this._event(ctx, assetId, 'cert', certId, { scheme, scope, issueDate, expiryDate, auditRef, certHash,
      ctabListVersion: list.version, certStatus: 'VALID' });
  }
  async RevokeCertificate(ctx, certId, assetId) {
    this._need(ctx, ROLE.CERT);
    const k = ctx.stub.createCompositeKey('ev', [assetId, 'cert', certId]);
    const c = await this._get(ctx, k);
    if (!c) throw new Error(`NOT_FOUND: certificate ${certId}`);
    if (c.by !== ctx.clientIdentity.getID()) throw new Error('ACCESS_DENIED: only the issuer can revoke');
    c.certStatus = 'REVOKED'; await this._put(ctx, k, c); return c;
  }

  // ---------- 5. Packager: lots linked to input batches (mass balance) ----------
 
// lossReason may be empty, unless more than 10% of the honey is lost
async PackageLot(ctx, lotId, inputsJson, packagingDate, packagedKg, label, lossReason) {
  const role = this._need(ctx, ROLE.PACKAGER);

  await this._newAssetId(ctx, lotId, 'lotId');
  this._pastDate(ctx, packagingDate, 'packagingDate');
  this._plain(label, 'label');

  const inputs = this._json(inputsJson, 'inputs');

  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('INVALID: at least one input batch is required');
  }

  const me = ctx.clientIdentity.getID();
  const seen = new Set();
  const prepared = [];
  let used = 0;

  for (const i of inputs) {
    this._text(i && i.batchId, 'batchId');
    if (typeof i.batchId !== 'string') throw new Error('INVALID: batchId must be text'); // ["B"] and "B" build the same key
    if (seen.has(i.batchId)) {
      throw new Error(`DUPLICATE: batch ${i.batchId} appears more than once`);
    }

    seen.add(i.batchId);

    const b = await this._get(ctx, `batch:${i.batchId}`);

    if (!b) {
      throw new Error(`NOT_FOUND: batch ${i.batchId}`);
    }

    if (b.owner !== me) {
      throw new Error(`ACCESS_DENIED: packager does not hold batch ${i.batchId}`);
    }

    if (b.pendingReceiver) {
      throw new Error(`PENDING: batch ${i.batchId} is being transferred`);
    }

    if (b.status !== 'TESTED') {
      throw new Error(`BLOCKED: batch ${i.batchId} has not passed laboratory testing`);
    }

    this._notBefore(packagingDate, 'packagingDate', b.harvestDate, 'harvestDate');
    this._notBefore(packagingDate, 'packagingDate', b.sampledOn, 'samplingDate');

    const amount = this._num(i.usedKg, 'usedKg');

    if (amount > b.remainingKg) {
      throw new Error(`INVALID: batch ${i.batchId} has insufficient stock`);
    }

    used = this._kg(used + amount);
    prepared.push({ batchId: i.batchId, usedKg: amount, batch: b });
  }

  const pk = this._num(packagedKg, 'packagedKg');

  if (pk > used) {
    throw new Error('MASS_BALANCE: packaged quantity exceeds input quantity (possible adulteration)');
  }

  const lossKg = this._kg(used - pk);
  if (lossKg > this._kg(used * MAX_LOSS) && !String(lossReason || '').trim()) {
    throw new Error(`LOSS: ${lossKg} kg are missing, more than ${MAX_LOSS * 100}% of the honey used; a reason is required`);
  }

  for (const i of prepared) {
    const b = i.batch;
    b.remainingKg = this._kg(b.remainingKg - i.usedKg);

    if (b.remainingKg === 0) {
      b.status = 'PACKAGED';
    }

    await this._save(ctx, b);
    // Index from batch to lots, so a recall does not read every lot of the ledger
    await this._put(ctx, ctx.stub.createCompositeKey('lotof', [i.batchId, lotId]), { lotId });
  }

  const lot = {
    type: 'lot',
    id: lotId,
    inputs: prepared.map(i => ({
      batchId: i.batchId,
      usedKg: i.usedKg
    })),
    packagingDate,
    packagedKg: pk,
    remainingKg: pk,
    lossKg,
    lossReason,
    label,
    owner: me,
    holder: { msp: ctx.clientIdentity.getMSPID(), role },
    pendingReceiver: null,
    status: 'PACKAGED',
    createdAt: this._ts(ctx)
  };

  await this._save(ctx, lot);
  return lot;
}

  // ---------- 6. INSSPA inspection / recall ----------
  async RecordInspection(ctx, inspId, assetId, findings, compliant, recall) {
    this._need(ctx, ROLE.INSSPA);
    const a = await this._asset(ctx, assetId);
    const isRecall = this._bool(recall, 'recall');
    const isCompliant = this._bool(compliant, 'compliant');
    // A recall covers every product that shares honey with the asset:
    // batch -> all its lots; lot -> its source batches and all the lots made from them
    const affected = new Set();
    if (isRecall) {
      affected.add(assetId);
      for (const batchId of a.type === 'lot' ? a.inputs.map(i => i.batchId) : [assetId]) {
        affected.add(batchId);
        for (const lotId of await this._lotsOf(ctx, batchId)) affected.add(lotId);
      }
    }
    const rec = await this._event(ctx, assetId, 'inspection', inspId,
      { findings, compliant: isCompliant, recall: isRecall, affected: [...affected] });
    for (const id of affected) {
      const x = await this._asset(ctx, id);
      if (!x.recalls || !x.recalls.length) { x.recalls = []; x.statusBefore = x.status; }
      x.recalls.push(`${assetId}/${inspId}`);
      x.status = 'WITHDRAWN';
      await this._save(ctx, x);
    }
    return rec;
  }
  // INSSPA can lift its own mistake. Only this recall is lifted: an asset under another recall stays withdrawn.
  // The inspected asset also needs a new compliant inspection before it is trusted again.
  async LiftRecall(ctx, assetId, inspId, reason) {
    this._need(ctx, ROLE.INSSPA);
    this._text(reason, 'reason');
    const insp = await this._get(ctx, ctx.stub.createCompositeKey('ev', [assetId, 'inspection', inspId]));
    if (!insp || !insp.recall) throw new Error(`NOT_FOUND: recall ${inspId} on ${assetId}`);
    const rec = await this._event(ctx, assetId, 'recall-lift', inspId, { reason, affected: insp.affected });
    for (const id of insp.affected) {
      const x = await this._asset(ctx, id);
      x.recalls = x.recalls.filter(k => k !== `${assetId}/${inspId}`);
      if (!x.recalls.length) { x.status = x.statusBefore; x.statusBefore = null; }
      await this._save(ctx, x);
    }
    return rec;
  }

  // The full identity Fabric gives the caller. It is the ID to use as a transfer receiver or in the CTAB list.
  async GetMyId(ctx) { return ctx.clientIdentity.getID(); }

  // ---------- 7. Consumer: read-only verification ----------
  async _provenance(ctx, assetId) {
    const out = { asset: await this._asset(ctx, assetId), events: await this._events(ctx, assetId), batches: [] };
    if (out.asset.type === 'lot') for (const i of out.asset.inputs) out.batches.push(await this._provenance(ctx, i.batchId));
    return out;
  }
  // Quantities and commercial references are shown only to the control bodies and to those who held the asset.
  // Everybody else sees the origin, the tests, the certificates and the inspections.
  _view(ctx, p) {
    const me = ctx.clientIdentity.getID(), a = p.asset;
    const control = [ROLE.LAB, ROLE.CERT, ROLE.CTAB, ROLE.INSSPA].includes(this._role(ctx));
    const party = [a.owner, a.producerId, a.pendingReceiver].includes(me) ||
      p.events.some(e => e.kind === 'transfer' && e.accepted && (e.from === me || e.to === me));
    const batches = p.batches.map(b => this._view(ctx, b));
    if (control || party) return { ...p, batches };
    const PRIVATE = ['quantityKg', 'remainingKg', 'packagedKg', 'lossKg', 'lossReason', 'details', 'pendingQty', 'pendingRef', 'usedKg', 'sentKg', 'receivedKg', 'dispatchRef'];
    const hide = o => Object.fromEntries(Object.entries(o).filter(([k]) => !PRIVATE.includes(k)));
    const asset = hide(a);
    if (a.inputs) asset.inputs = a.inputs.map(hide);
    return { asset, events: p.events.map(hide), batches };
  }
  async GetProvenance(ctx, assetId) { return this._view(ctx, await this._provenance(ctx, assetId)); }

async VerifyProduct(ctx, assetId) {
  const p = await this._provenance(ctx, assetId);
  const now = new Date(this._ts(ctx));

  const batches = p.asset.type === 'lot' ? p.batches : [p];

  // The product itself plus its input batches: bad evidence on any of them must remove trust
  const all = p.asset.type === 'lot' ? [p, ...p.batches] : [p];

  const flags = {
    originDeclared: batches.every(
      b => !!b.asset.apiaryId
    ),

    // Every batch needs a lab test; a test on the lot is optional
    labPassed: all.every(
      x => this._labOk(x.events, x.asset.type === 'lot')
    ),

    // Inspections are optional, but the latest one must be compliant
    inspectionPassed: all.every(
      x => this._inspectionOk(x.events)
    ),

    validCertificate: batches.every(b => {
      const latest = b.events.filter(e => e.kind === 'cert').pop();
      if (!latest) return false;
      const start = new Date(latest.issueDate);
      const expiry = new Date(latest.expiryDate);

      return (
        latest.certStatus === 'VALID' &&
        start <= now &&
        expiry > now
      );
    }),

    noRecall:
      p.asset.status !== 'WITHDRAWN' &&
      batches.every(b => b.asset.status !== 'WITHDRAWN')
  };

  // A suspended certifier does not cancel its earlier certificates, but the consumer is told
  const list = await this._get(ctx, 'ctab:current');
  const warnings = [];
  for (const b of batches) {
    const cert = b.events.filter(e => e.kind === 'cert').pop();
    const body = cert && list && list.bodies.find(x => x.id === cert.by);
    if (cert && !(body && body.status === 'APPROVED' && body.scope.includes(cert.scheme))) {
      warnings.push(`The certifier of batch ${b.asset.id} is not currently approved by CTAB`);
    }
  }

  return {
    assetId,
    status: p.asset.status,
    flags,
    warnings,

    trusted:
      flags.originDeclared &&
      flags.labPassed &&
      flags.inspectionPassed &&
      flags.validCertificate &&
      flags.noRecall,

    provenance: this._view(ctx, p)
  };
}


}
module.exports = BeeChain;
module.exports.contracts = [BeeChain];
