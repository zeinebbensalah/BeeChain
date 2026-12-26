// Tests the demo page in Chrome. Usage: node test/demo.mjs [folder for screenshots]   (CHROME = path of the browser, if needed)
import { spawn } from 'child_process'; import { writeFileSync, mkdtempSync } from 'fs'; import { tmpdir } from 'os'; import { join } from 'path';
const shots = process.argv[2];
const url = new URL('../demo/beechain-demo.html', import.meta.url).href;
const p = spawn(process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--disable-gpu', '--remote-debugging-port=0', '--window-size=1400,900', '--hide-scrollbars', '--user-data-dir=' + mkdtempSync(join(tmpdir(), 'bee')), url]);
let log = ''; p.stderr.on('data', d => log += d);
let t; for (let i = 0; i < 60 && !t; i++) {
  await new Promise(r => setTimeout(r, 300)); const port = /127\.0\.0\.1:(\d+)/.exec(log)?.[1];
  if (port) t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page' && x.url.startsWith('file:'));
}
if (!t) { console.error('Chrome did not start', log); p.kill(); process.exit(1); }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); let n = 0; const w = {}; const errs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) w[d.id](d.result); if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.text); };
const send = (method, params = {}) => new Promise(r => { w[++n] = r; ws.send(JSON.stringify({ id: n, method, params })); });
const js = async e => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${e}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) errs.push(r.exceptionDetails.exception?.description); return r.result?.value; };
const shot = async f => { const r = await send('Page.captureScreenshot'); writeFileSync(f, Buffer.from(r.data, 'base64')); };
await send('Runtime.enable'); await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
for (let i = 0; i < 50 && !(await js(`return document.readyState==='complete'&&typeof roles==='function'`)); i++) await new Promise(r => setTimeout(r, 100));
let bad = 0; const check = (name, v) => { console.log(v ? 'PASS' : 'FAIL', name); if (!v) bad++; };
await js(`await $('demo').onclick()`); await js(`role='packager';roles();acts()`);
check('D1 Correct lot is shown as verified', /Verified/.test(await js(`return $('vres').innerText`))); if (shots) await shot(join(shots, 'd_image3.png'));
const go = (r, f, a) => js(`return await run('${r}','${f}',${JSON.stringify(a)})`), ver = id => js(`$('qr').value='${id}';await $('ver').onclick();return $('vres').innerText`);
const day = new Date().toISOString().slice(0, 10), batch = async id => { await go('producer', 'create', { id, apiary: 'A', location: 'Beja', date: day, type: 'thyme', qty: 10 }); await go('producer', 'dispatch', { asset: id, to: 'packager1', qty: 10, ref: 'D' }); await go('packager', 'receive', { asset: id, kg: 10, accept: 'yes' }); };
const pack = (id, b) => go('packager', 'pack', { id, batch: b, used: 10, pk: 10, label: 'x' }), test = (b, result, r = 'lab') => go(r, 'test', { asset: b, moisture: 17, hmf: 10, result });
await batch('U1'); check('D2 Untested honey cannot be packaged', /BLOCKED/.test((await pack('LU', 'U1')).err));
await test('U1', 'PASS'); await pack('LU', 'U1'); check('D3 Lot without a certificate is not verified', /not verified/.test(await ver('LU')));
await batch('U2'); await test('U2', 'FAIL'); await test('U2', 'PASS'); check('D4 One laboratory cannot erase a FAIL', /BLOCKED/.test((await pack('LF', 'U2')).err));
await test('U2', 'PASS', 'lab2'); check('D5 A second laboratory can confirm', (await pack('LF', 'U2')).ok === 1);
const code = '<img src=x onerror=window.hacked=1>'; await go('producer', 'create', { id: code, apiary: 'A', location: 'x', date: day, type: 'thyme', qty: 1 }); await js(`assets();form();await new Promise(r=>setTimeout(r,500))`);
check('D6 Code typed in a name is shown as text, not run', await js(`return $('assets').innerText.includes('<img')&&!window.hacked&&!document.querySelector('#assets img')`));
await js(`await $('demo').onclick()`); await go('ctab', 'publish', { approve: 'no' }); check('D7 Suspended certifier gives a warning', /not currently approved/.test(await ver('L1')));
await js(`await $('demo').onclick();role='insspa';roles();acts()`); await go('insspa', 'inspect', { asset: 'B1', findings: 'suspected adulteration', compliant: 'no', recall: 'yes' }); await js(`assets();hist();form();$('msg').innerHTML='<div class="msg ok">✔ Accepted and added to a new block.</div>'`);
check('D8 Recalled lot is not verified', /WITHDRAWN/.test(await ver('L1'))); if (shots) await shot(join(shots, 'd_image4.png'));
const rec = await js(`$('act').value='lift';form();return document.querySelector('[data-k=rec]').value`); check('D9 INSSPA can lift the recall', (await go('insspa', 'lift', { rec, reason: 'mistake' })).ok === 1 && /PACKAGED/.test(await ver('L1')));
check('D11 HTML code as honey type is refused', /honeyType/.test((await go('producer', 'create', { id: 'H', apiary: 'A', location: 'x', date: day, type: code, qty: 1 })).err));
await js(`await $('demo').onclick()`); const before = await js(`return $('vres').innerText`);
await js(`role='lab';roles();acts();document.querySelector('[data-k=asset]').value='B1';document.querySelector('[data-k=result]').value='FAIL';await $('go').onclick()`); // Verify is not clicked again
check('D12 The verdict on the screen changes after a FAIL', /^Verified/.test(before.trim()) && /not verified/.test(await js(`return $('vres').innerText`))); if (shots) await shot(join(shots, 'd_fail.png'));
check('D10 No JavaScript error on the page', errs.length === 0); if (errs.length) console.log(errs);
console.log(`${12 - bad}/12 passed`); ws.close(); p.kill(); process.exitCode = bad ? 1 : 0;
