'use strict';
const { Contract } = require('fabric-contract-api');

// MSP identifiers that map to the participant roles of BeeChain
const ROLE = {
  PRODUCER: 'ProducerMSP', COLLECTION: 'CollectionMSP', LAB: 'LabMSP',
  CERT: 'CertBodyMSP', CTAB: 'CTABMSP', PACKAGER: 'PackagerMSP',
  LOGISTICS: 'LogisticsMSP', RETAILER: 'RetailerMSP', INSSPA: 'INSSPAMSP',
};
const HOLDERS = [ROLE.PRODUCER, ROLE.COLLECTION, ROLE.PACKAGER, ROLE.LOGISTICS, ROLE.RETAILER];

// The standard Fabric test network has only two organizations, so each one groups several roles.
// There, the user's certificate must also carry the attribute "beechain.role" with ONE of these names.
const SHARED_ORG = {
  Org1MSP: { producer: ROLE.PRODUCER, collection: ROLE.COLLECTION, packager: ROLE.PACKAGER, logistics: ROLE.LOGISTICS, retailer: ROLE.RETAILER },
  Org2MSP: { lab: ROLE.LAB, cert: ROLE.CERT, ctab: ROLE.CTAB, insspa: ROLE.INSSPA },
};

class BeeChain extends Contract {
  // ---------- helpers ----------
  _need(ctx, ...roles) {
    const msp = ctx.clientIdentity.getMSPID();
    // Dedicated organization: it has one role. Shared organization: the role comes from the user's certificate.
    const shared = SHARED_ORG[msp];
    const role = shared ? shared[ctx.clientIdentity.getAttributeValue('beechain.role')] : msp;
    if (!roles.includes(role)) throw new Error(`ACCESS_DENIED: ${msp} user with role ${role || 'none'} cannot perform this action`);
    return msp;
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
    const rec = { kind, id, assetId, by: ctx.clientIdentity.getID(), msp: ctx.clientIdentity.getMSPID(), at: this._ts(ctx), ...data };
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
  // Accepts only real calendar dates written YYYY-MM-DD (2026-02-31 is refused)
  _date(v, name) {
    const d = new Date(`${v}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
      throw new Error(`INVALID: ${name} must be a real date (YYYY-MM-DD)`);
    }
  }
  // Batches and lots share one ID space, because evidence is stored by asset ID
  async _newAssetId(ctx, id, name) {
    this._text(id, name);
    for (const type of ['batch', 'lot']) {
      if (await this._get(ctx, `${type}:${id}`)) throw new Error(`EXISTS: ${type} ${id}`);
    }
  }

  // True if the most recent events of this kind are all good. Two events in the same second: a bad one wins.
  // With no event of this kind, returns ifNone.
  _latestOk(events, kind, isGood, ifNone) {
    const list = events.filter(e => e.kind === kind);
    if (list.length === 0) return ifNone;
    const last = list.reduce((max, e) => (e.at > max ? e.at : max), '');
    return list.filter(e => e.at === last).every(isGood);
  }

  // ---------- 1. Producer: create the original batch ----------
  async CreateBatch(ctx, batchId, apiaryId, location, harvestDate, honeyType, quantityKg, details) {
    this._need(ctx, ROLE.PRODUCER);
    await this._newAssetId(ctx, batchId, 'batchId');
    this._text(apiaryId, 'apiaryId');
    this._text(location, 'location');
    this._date(harvestDate, 'harvestDate');
    const q = this._num(quantityKg, 'quantityKg');
    const batch = { type: 'batch', id: batchId, producerId: ctx.clientIdentity.getID(), apiaryId, location,
      harvestDate, honeyType, quantityKg: q, remainingKg: q, details, owner: ctx.clientIdentity.getID(),
      pendingReceiver: null, status: 'CREATED', createdAt: this._ts(ctx) };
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
  this._need(ctx, ...HOLDERS);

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


  // ---------- 3. Laboratory ----------
  async RecordLabTest(ctx, testId, assetId, sampleId, samplingDate, resultsJson, status, reportHash) {
    this._need(ctx, ROLE.LAB);
    const a = await this._asset(ctx, assetId);
    if (!['PASS', 'FAIL'].includes(status)) throw new Error('INVALID: status must be PASS or FAIL');
    this._date(samplingDate, 'samplingDate');
    const rec = await this._event(ctx, assetId, 'labtest', testId,
      { sampleId, samplingDate, results: JSON.parse(resultsJson), status, reportHash });
    if (a.type === 'batch' && a.status !== 'WITHDRAWN') {
      // An empty batch that passes again stays PACKAGED
      if (status === 'FAIL') a.status = 'FAILED_TEST';
      else a.status = a.remainingKg > 0 ? 'TESTED' : 'PACKAGED';
      await this._save(ctx, a);
    }
    return rec;
  }

  // ---------- 4. CTAB list and certification ----------
  async PublishApprovedBodies(ctx, version, bodiesJson, officialRef) {
    this._need(ctx, ROLE.CTAB);
    const bodies = JSON.parse(bodiesJson); // [{id, scope, status}]
    const list = { version, bodies, officialRef, publishedBy: ctx.clientIdentity.getID(), at: this._ts(ctx) };
    await this._put(ctx, 'ctab:current', list);
    return list;
  }
  async IssueCertificate(ctx, certId, assetId, scheme, scope, issueDate, expiryDate, auditRef, certHash) {
    const msp = this._need(ctx, ROLE.CERT);
    const a = await this._asset(ctx, assetId);
    const list = await this._get(ctx, 'ctab:current');
    if (!list) throw new Error('NO_CTAB_LIST: no approved-bodies list published');
    const me = ctx.clientIdentity.getID();
    const ok = list.bodies.find(b => b.id === me && b.status === 'APPROVED' && b.scope.includes(scheme));
    if (!ok) throw new Error('NOT_APPROVED: certification body not approved by CTAB for this scheme');
    this._date(issueDate, 'issueDate');
    this._date(expiryDate, 'expiryDate');
    if (new Date(expiryDate) <= new Date(issueDate)) throw new Error('INVALID: expiry must follow issue date');
    // A batch needs a lab test whose latest result is PASS; a lot must not have failed its own test
    const events = await this._events(ctx, assetId);
    if (!this._latestOk(events, 'labtest', e => e.status === 'PASS', a.type === 'lot')) {
      throw new Error('BLOCKED: the latest laboratory result is not PASS');
    }
    return this._event(ctx, assetId, 'cert', certId, { scheme, scope, issueDate, expiryDate, auditRef, certHash,
      ctabListVersion: list.version, certStatus: 'VALID', msp });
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
 
async PackageLot(ctx, lotId, inputsJson, packagingDate, packagedKg, label) {
  this._need(ctx, ROLE.PACKAGER);

  await this._newAssetId(ctx, lotId, 'lotId');
  this._date(packagingDate, 'packagingDate');

  const inputs = JSON.parse(inputsJson);

  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('INVALID: at least one input batch is required');
  }

  const me = ctx.clientIdentity.getID();
  const seen = new Set();
  const prepared = [];
  let used = 0;

  for (const i of inputs) {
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

  for (const i of prepared) {
    const b = i.batch;
    b.remainingKg = this._kg(b.remainingKg - i.usedKg);

    if (b.remainingKg === 0) {
      b.status = 'PACKAGED';
    }

    await this._save(ctx, b);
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
    label,
    owner: me,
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
    const isRecall = String(recall) === 'true';
    const rec = await this._event(ctx, assetId, 'inspection', inspId,
      { findings, compliant: String(compliant) === 'true', recall: isRecall });
    if (isRecall) {
      a.status = 'WITHDRAWN'; await this._save(ctx, a);
      if (a.type === 'batch') {           // propagate the recall to every lot made from this batch
        // ';' is the character right after ':', so this range covers every lot ID, in any alphabet
        const it = await ctx.stub.getStateByRange('lot:', 'lot;');
        for (;;) {
          const r = await it.next();
          if (r.value && r.value.value.length) {
            const l = JSON.parse(r.value.value.toString());
            if (l.inputs.some(i => i.batchId === a.id) && l.status !== 'WITHDRAWN') { l.status = 'WITHDRAWN'; await this._save(ctx, l); }
          }
          if (r.done) { await it.close(); break; }
        }
      }
    }
    return rec;
  }

  // The full identity Fabric gives the caller. It is the ID to use as a transfer receiver or in the CTAB list.
  async GetMyId(ctx) { return ctx.clientIdentity.getID(); }

  // ---------- 7. Consumer: read-only verification ----------
  async GetProvenance(ctx, assetId) {
    const a = await this._asset(ctx, assetId);
    const ev = (await this._events(ctx, assetId)).sort((x, y) => x.at.localeCompare(y.at));
    const out = { asset: a, events: ev, batches: [] };
    if (a.type === 'lot') for (const i of a.inputs) out.batches.push(await this.GetProvenance(ctx, i.batchId));
    return out;
  }
  

async VerifyProduct(ctx, assetId) {
  const p = await this.GetProvenance(ctx, assetId);
  const now = new Date(this._ts(ctx));

  const batches = p.asset.type === 'lot' ? p.batches : [p];

  // The product itself plus its input batches: bad evidence on any of them must remove trust
  const all = p.asset.type === 'lot' ? [p, ...p.batches] : [p];
  const isPass = e => e.status === 'PASS';

  const flags = {
    originDeclared: batches.every(
      b => !!b.asset.apiaryId
    ),

    // Every batch needs a lab test; a test on the lot is optional. The latest result counts.
    labPassed: all.every(
      x => this._latestOk(x.events, 'labtest', isPass, x.asset.type === 'lot')
    ),

    // Inspections are optional, but the latest one must be compliant
    inspectionPassed: all.every(
      x => this._latestOk(x.events, 'inspection', e => e.compliant, true)
    ),

    validCertificate: batches.every(b => {
      const certificates = b.events
        .filter(e => e.kind === 'cert')
        .sort(
          (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()
        );

      if (certificates.length === 0) {
        return false;
      }

      const latest = certificates[0];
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

  return {
    assetId,
    status: p.asset.status,
    flags,

    trusted:
      flags.originDeclared &&
      flags.labPassed &&
      flags.inspectionPassed &&
      flags.validCertificate &&
      flags.noRecall,

    provenance: p
  };
}


}
module.exports = BeeChain;
module.exports.contracts = [BeeChain];
