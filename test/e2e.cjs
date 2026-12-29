// Real pages in headless Chrome with a stand-in Phantom (real ed25519 key) and a stand-in RPC.  SHOTS=<dir> saves screenshots.
'use strict';
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const pp = require(process.env.PUPPETEER || 'puppeteer-core'), PORT = 18427, U = 'http://localhost:' + PORT, T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
let pass = 0; const ok = (c, m, x) => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x))); if (c) pass++; else process.exitCode = 1; };
setTimeout(() => { console.log('TIMEOUT'); process.exit(1); }, 55000).unref();
const key = () => { const k = crypto.generateKeyPairSync('ed25519'); return { k, pub: k.publicKey.export({ format: 'der', type: 'spki' }).subarray(12) }; };
(async () => {
  const user = key(), pool = key(), mint = key(), bal = new Map(); let S, MINT;
  const rpc = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { const { method, params: p } = JSON.parse(b); let v = null;
    if (method === 'getAccountInfo') v = { value: { owner: T22, data: { parsed: { type: 'mint', info: { decimals: 6 } } } } }; if (method === 'getSlot') v = 389112044;
    if (method === 'getMultipleAccounts') v = { context: { slot: 389112044 }, value: p[0].map((a) => { const h = bal.get(a); if (!h) return null; const d = Buffer.alloc(165); S.b58dec(MINT).copy(d); S.b58dec(h[0]).copy(d, 32); d.writeBigUInt64LE(BigInt(h[1]) * 1000000n, 64); return { owner: T22, data: [d.toString('base64')] }; }) };
    r.end(JSON.stringify({ result: v })); }); }); await new Promise((r) => rpc.listen(0, r));
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', enc = (b) => { let n = BigInt('0x' + b.toString('hex')), o = ''; while (n) { o = A[Number(n % 58n)] + o; n /= 58n; } for (const x of b) { if (x) break; o = '1' + o; } return o; };
  const POOL = enc(pool.pub), USER = enc(user.pub); MINT = enc(mint.pub);
  Object.assign(process.env, { SOL_RPCS: 'http://127.0.0.1:' + rpc.address().port, DATA_PATH: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sohm-e2e-')), 'd.json'), PORT: String(PORT), REWARDS_WALLET: POOL, ADMIN_KEY: 'k' });
  S = require('../server/index.js'); await S.start(); const set = (w, n) => bal.set(S.ataAddress(w, MINT, T22), [w, n]);
  const b = await pp.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' }), errs = [], shots = process.env.SHOTS;
  try {
    const open = async (w, h, wallet = true) => { const p = await (await b.createBrowserContext()).newPage(); p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && !/og.png|favicon/.test(m.text()) && errs.push(m.text())); await p.setViewport({ width: w, height: h });
      if (wallet) { await p.exposeFunction('__sign', (m) => [...crypto.sign(null, Buffer.from(m), user.k.privateKey)]); await p.evaluateOnNewDocument((pk) => { const calls = (window.__calls = []); const ph = { isPhantom: true, publicKey: null, on() {}, connect: async () => { ph.publicKey = { toString: () => pk }; return { publicKey: ph.publicKey }; }, disconnect: async () => {}, signMessage: async (m) => { calls.push('signMessage'); return { signature: Uint8Array.from(await window.__sign(Array.from(m))) }; } }; window.phantom = { solana: new Proxy(ph, { get: (t, k) => { if (k in t) return t[k]; if (typeof k === 'string') calls.push('UNEXPECTED ' + k); } }) }; }, USER); } return p; };
    const txt = (p, s) => p.$eval(s, (e) => e.textContent), click = (p, s) => p.$eval(s, (e) => e.click()), until = async (f, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await f()) return true; } catch (e) {} await new Promise((r) => setTimeout(r, 100)); } return false; };
    const p = await open(1440, 900); await p.goto(U + '/app#stake', { waitUntil: 'domcontentloaded' });
    ok(await until(async () => /launches/.test(await txt(p, '#pre'))), 'before launch the app says staking opens at launch');
    await S.setMint(MINT); set(USER, 2500000); set(POOL, 400000000); await S.sample(); await p.reload({ waitUntil: 'domcontentloaded' });
    await click(p, '#connectBtn'); ok(await until(async () => /2\.50M/.test(await txt(p, '#yBal'))), 'connect shows the real wallet balance');
    await click(p, '#stakeBtn'); ok(await until(async () => /Staking\./.test(await txt(p, '#yState'))), 'one click and one signature stakes', await txt(p, '#toast'));
    ok(await until(async () => /5,393,817%/.test(await txt(p, '#yApy'))), 'APY shows 5,393,817%');
    const calls = await p.evaluate(() => window.__calls.filter((x) => !/then|toJSON/.test(x))); ok(calls.join() === 'signMessage', 'the wallet is only ever asked for one message signature', calls);
    S.state().wallets[USER].from = S.state().epochStart; for (let i = 0; i < 3; i++) { await S.sample(); S.settle(S.state().epochStart + 28800e3); } S.state().epochStart = Date.now() - 9e6;
    ok(await until(async () => /75,752/.test(await txt(p, '#yEarned')), 14000), 'three rebases show 75,752.5 sOHM earned', await txt(p, '#yEarned'));
    if (shots) await p.screenshot({ path: shots + '/stake.png' });
    await click(p, '#claimBtn'); ok(await until(async () => /queued/.test(await txt(p, '#claims'))), 'claim is queued and listed');
    set(POOL, 0); await S.sample(); await click(p, '[data-view=dash]'); ok(await until(async () => (await txt(p, '#mApy')) === '0%', 8000), 'an empty rewards wallet shows 0% APY'); set(POOL, 400000000); await S.sample(); await until(async () => /5,393/.test(await txt(p, '#mApy')));
    const views = [['dash', '/app#dash', 1440, 900], ['calc', '/app#calc', 1440, 900], ['landing', '/', 1440, 900], ['docs', '/docs', 1440, 900], ['m-landing', '/', 390, 844], ['m-dash', '/app#dash', 390, 844], ['m-stake', '/app#stake', 390, 844], ['m-docs', '/docs', 390, 844]];
    await Promise.all(views.map(async ([n, u, w, h]) => { const q = await open(w, h, false); await q.goto(U + u, { waitUntil: 'load' }); await new Promise((r) => setTimeout(r, 1200)); const over = await q.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(over <= 0, n + ' fits its width', over); ok(await q.evaluate(() => scrollY) === 0, n + ' opens at the top');
      if (shots) { await q.evaluate(() => document.querySelectorAll('.reveal').forEach((e) => e.classList.add('in'))); await new Promise((r) => setTimeout(r, 800)); await q.screenshot({ path: shots + '/' + n + '.png', fullPage: n === 'landing' || n === 'm-landing' }); } }));
    ok(!errs.length, 'no console errors', errs); console.log(pass + ' passed');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); process.exit(); }
})();
