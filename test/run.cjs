// node test/run.cjs : staking math, sessions, claims, payouts (against a stand-in RPC) + read-only checks on Solana mainnet
'use strict';
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { execFile } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sohm-')), MIN = 60000, H8 = 28800e3;
let pass = 0; const ok = (c, m, x) => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || x === undefined ? '' : '  got ' + JSON.stringify(x))); if (c) pass++; else process.exitCode = 1; };
const near = (a, b) => Math.abs(a - b) < 0.01;
(async () => {
  const chain = { bal: new Map(), txs: new Map(), sent: [], height: 1000, down: false }; let S;
  const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const mk = () => { const k = crypto.generateKeyPairSync('ed25519'), pub = k.publicKey.export({ format: 'der', type: 'spki' }).subarray(12), seed = k.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16); return { k, pub, seed }; };
  const fake = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { const { method, params: p } = JSON.parse(b); let v; const send = (o) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(o)); };
    if (chain.down) return send({ error: { message: 'down' } });
    if (method === 'getAccountInfo') v = { value: p[0] === chain.mint ? { owner: T22, data: { parsed: { type: 'mint', info: { decimals: 6 } } } } : null };
    else if (method === 'getMultipleAccounts') v = { context: { slot: 77 }, value: p[0].map((ata) => { const h = chain.bal.get(ata); if (!h) return null; const d = Buffer.alloc(165); S.b58dec(chain.mint).copy(d, 0); S.b58dec(h.owner).copy(d, 32); d.writeBigUInt64LE(BigInt(Math.round(h.n * 1e6)), 64); return { owner: T22, data: [d.toString('base64'), 'base64'] }; }) };
    else if (method === 'getSlot') v = 77; else if (method === 'getBlockHeight') v = chain.height; else if (method === 'getSignatureStatuses') v = { value: [null] };
    else if (method === 'getTransaction') v = chain.txs.get(p[0]) || null; else if (method === 'getLatestBlockhash') v = { value: { blockhash: chain.mint, lastValidBlockHeight: 1150 } };
    else if (method === 'simulateTransaction') v = { value: { err: null } }; else if (method === 'sendTransaction') { chain.sent.push(p[0]); v = 'x'; } else return send({ error: { message: 'no ' + method } }); send({ result: v }); }); });
  await new Promise((r) => fake.listen(0, r));
  const pool = mk(), A = mk(), B = mk(), C = mk(), mint = mk(); const PORT = 18426;
  Object.assign(process.env, { SOL_RPCS: 'http://127.0.0.1:' + fake.address().port, DATA_PATH: path.join(dir, 'd.json'), ADMIN_KEY: 'test-admin', PORT: String(PORT), SAMPLE_SEC: '99999' });
  const enc = (buf) => { const a = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let n = BigInt('0x' + Buffer.from(buf).toString('hex')), o = ''; while (n) { o = a[Number(n % 58n)] + o; n /= 58n; } for (const x of buf) { if (x) break; o = '1' + o; } return o; };
  for (const w of [pool, A, B, C, mint]) w.addr = enc(w.pub); process.env.REWARDS_WALLET = pool.addr; chain.mint = mint.addr;
  S = require('../server/index.js'); const db = S.state(), U = 'http://127.0.0.1:' + PORT; await S.start();
  const hold = (w, n) => chain.bal.set(S.ataAddress(w.addr, mint.addr, T22), { owner: w.addr, n });
  const post = async (u, b, h = {}) => (await fetch(U + u, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) })).json(), adm = (u, b) => post('/api/admin/' + u, b, { 'x-admin-key': 'test-admin' });
  const auth = async (w, signer = w) => { const m = await (await fetch(U + '/api/session?wallet=' + w.addr)).json(); return { exp: m.exp, sig: S.b58enc(crypto.sign(null, Buffer.from(m.message), signer.k.privateKey)) }; };
  const stake = async (w) => post('/api/stake', { wallet: w.addr, auth: await auth(w) }), W = (w) => db.wallets[w.addr];
  const nextEpoch = async (pre) => { if (pre) await pre(); await S.sample(); return S.settle(db.epochStart + H8); };

  hold(A, 1e6); hold(B, 1e6); hold(C, 500); hold(pool, 1e8);
  ok(/opens the moment/.test((await stake(A)).error), 'staking is closed before launch');
  ok((await post('/api/admin/mint', { mint: mint.addr })).error === 'no', 'admin calls need the key');
  ok(/not a token mint/.test((await adm('mint', { mint: A.addr })).error), 'a non-mint address is refused');
  ok((await adm('mint', { mint: mint.addr })).ok, 'launch: mint is set and staking opens');
  ok(Math.round((await (await fetch(U + '/api/metrics')).json()).targetApy) === 5393817, 'APY is 5,393,817% at 1% per 8 hours');
  ok(/not from this wallet/.test((await post('/api/stake', { wallet: A.addr, auth: await auth(A, B) })).error), "someone else's signature is refused");
  ok((await post('/api/stake', { wallet: A.addr })).auth, 'no signature is refused');
  ok(/at least/.test((await stake(C)).error), 'below the minimum is refused');
  ok((await stake(A)).on && (await stake(B)).on, 'two wallets stake'); W(A).from = W(B).from = db.epochStart;
  await nextEpoch(); ok(near(W(A).earned, 10000), 'full epoch pays 1%', W(A).earned);
  await nextEpoch(); ok(near(W(A).earned, 20100), 'unclaimed rewards compound', W(A).earned);
  hold(A, 4e5); await S.sample(); hold(A, 1e6); let e = W(A).earned; await nextEpoch(); ok(near(W(A).earned - e, (4e5 + e) * 0.01), 'dip and rebuy pays on the lowest balance', W(A).earned - e);
  hold(A, 3e6); await S.sample(); e = W(A).earned; await nextEpoch(); ok(near(W(A).earned - e, (1e6 + e) * 0.01), 'tokens added mid-epoch wait for the next one'); e = W(A).earned; await nextEpoch(); ok(near(W(A).earned - e, (3e6 + e) * 0.01), 'then they count');
  hold(C, 1e6); await stake(C); W(C).from = db.epochStart + H8 * 0.75; await nextEpoch(); ok(near(W(C).earned, 2500), 'joining late pays for the time staked', W(C).earned);
  hold(C, 0); e = W(C).earned; await nextEpoch(); ok(near(W(C).earned - e, e * 0.01), 'selling everything stops the reward on it');
  const start = db.epochStart; chain.down = true; let threw = false; try { await S.sample(); } catch (_) { threw = true; } ok(threw && db.epochStart === start, 'if Solana cannot be read, no epoch is closed'); chain.down = false;
  // pool limit
  await S.sample(); const owed = [A, B, C].reduce((s, w) => s + W(w).earned, 0); hold(pool, owed + 100); await S.sample(); await S.settle(db.epochStart + H8); let m = S.metrics(); ok(m.pool.owed <= m.pool.held + 1e-6 && m.pool.owed > m.pool.held - 0.01, 'a short pool scales rewards to exactly what is left', m.pool);
  const o2 = m.pool.owed; await nextEpoch(); m = S.metrics(); ok(near(m.pool.owed, o2) && m.apy === 0 && !m.funded, 'an empty pool pays nothing and shows 0% APY');
  hold(pool, 1e8); await S.sample();
  // claims and payouts
  const amt = W(A).earned; let r = await post('/api/claim', { wallet: A.addr, auth: await auth(A) }); ok(near(r.amount, amt) && r.earned === 0, 'claim queues the full amount');
  ok(/nothing to claim/.test((await post('/api/claim', { wallet: A.addr, auth: await auth(A) })).error), 'it cannot be claimed twice'); ok(near(S.metrics().pool.owed, m.pool.owed), 'a queued claim still counts as owed');
  const kf = path.join(dir, 'k'), af = path.join(dir, 'a'); fs.writeFileSync(kf, S.b58enc(Buffer.concat([pool.seed, pool.pub]))); fs.writeFileSync(af, 'test-admin');
  const pay = (...a) => new Promise((z) => execFile(process.execPath, [path.join(__dirname, '../tools/payout.cjs'), ...a], { env: { ...process.env, SITE: U, ADMIN_KEY_FILE: af, KEY_FILE: kf, DATA_PATH: path.join(dir, 'none.json') } }, (x, o, er) => z(o + er)));
  ok(/Nothing sent/.test(await pay()) && !chain.sent.length, 'payout tool sends nothing by default');
  const out = await pay('--send'); ok(chain.sent.length === 1 && db.claims[0].status === 'sent', 'payout tool sends with --send', out);
  const raw = Buffer.from(chain.sent[0], 'base64'); ok(crypto.verify(null, raw.subarray(65), pool.k.publicKey, raw.subarray(1, 65)) && raw.subarray(raw.length - 9, raw.length - 1).readBigUInt64LE() === BigInt(Math.round(db.claims[0].amount * 1e6)), 'payout is validly signed for the exact amount');
  await pay('--send'); ok(chain.sent.length === 1, 'running it again does not pay twice');
  await S.checkPayouts(); ok(db.claims[0].status === 'sent', 'not marked paid until it is on chain');
  chain.txs.set(db.claims[0].sig, { meta: { err: null, preTokenBalances: [], postTokenBalances: [{ mint: mint.addr, owner: A.addr, uiTokenAmount: { amount: String(Math.round(db.claims[0].amount * 1e6)) } }] } }); await S.checkPayouts(); ok(db.claims[0].status === 'paid' && near(W(A).claimed, amt), 'marked paid once the tokens arrive');
  await post('/api/unstake', { wallet: B.addr, auth: await auth(B) }); e = W(B).earned; await nextEpoch(); ok(W(B).earned === e && e > 0, 'stopping keeps earned rewards and ends new ones');
  const saved = JSON.parse(fs.readFileSync(process.env.DATA_PATH, 'utf8')); ok(saved.wallets[A.addr].earned === W(A).earned, 'the ledger is saved to disk');
  ok((await fetch(U + '/..%2fserver/index.js')).status !== 200 && (await fetch(U + '/data.json')).status === 404, 'server files are not reachable');
  for (const p of ['/', '/app', '/docs']) { const t = await (await fetch(U + p)).text(); ok(!/bond|__SITE__/i.test(t), p + ' is fully filled in', (t.match(/.{20}(bond|__SITE__).{20}/i) || [])[0]); }
  // mainnet, read only: our token account address must match Solana's own answer for a real holder
  try { const live = async (method, params) => { const j = await (await fetch('https://api.mainnet-beta.solana.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) })).json(); if (j.error) throw Error(j.error.message); return j.result; };
    const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', tp = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', who = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', a = await live('getTokenAccountsByOwner', [who, { mint: usdc }, { encoding: 'jsonParsed' }]);
    if (a.value.length) ok(a.value.some((x) => x.pubkey === S.ataAddress(who, usdc, tp)), 'mainnet: derived token account matches Solana'); else console.log('skip mainnet: sample wallet holds no USDC');
  } catch (x) { console.log('skip mainnet check: ' + x.message); }
  console.log(pass + ' passed'); process.exit();
})().catch((e) => { console.error(e); process.exit(1); });
