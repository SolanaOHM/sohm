// sOHM ($sOHM): OHM-style (3,3) staking on Solana where the stake never leaves the holder's wallet.
// Staking is a free signed message. The server reads each staker's token account from Solana, and every epoch
// credits rewards on the LOWEST balance seen during that epoch. Rewards are paid from one public rewards wallet
// and can never be credited beyond what that wallet holds. This server never receives user funds and holds no keys.
// Dependency-free: Node http + crypto.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..'), E = process.env;
try { for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && E[m[1]] === undefined) E[m[1]] = m[2]; } } catch (e) {}

const PORT = E.PORT || 8426;
const SITE_URL = (E.SITE_URL || 'https://sohmsol.xyz').replace(/\/$/, ''), X_URL = E.X_URL || '', GITHUB_URL = E.GITHUB_URL || 'https://github.com/SolanaOHM';
const DATA_PATH = E.DATA_PATH || path.join(ROOT, 'data.json');
const REWARDS_WALLET = E.REWARDS_WALLET || '';               // public: pays rewards, never receives stakes
const ADMIN_KEY = E.ADMIN_KEY || '';
const RATE = +(E.RATE || 0.01);                               // 1% per epoch
const REBASE_SEC = +(E.REBASE_SEC || 28800);                  // 8 hours
const SAMPLE_SEC = +(E.SAMPLE_SEC || 300);                    // how often balances are read inside an epoch
const MIN_STAKE = +(E.MIN_STAKE || 10000), MIN_CLAIM = +(E.MIN_CLAIM || 1), TOTAL_SUPPLY = +(E.TOTAL_SUPPLY || 1e9);
const RPCS = (E.SOL_RPCS || 'https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com').split(',');
const EPOCHS_YR = 365 * 86400 / REBASE_SEC;

async function rpc(method, params) {
  let err; for (const u of RPCS) { try {
    const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
    const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; } catch (e) { err = e; } }
  throw err || new Error('rpc');
}
// ---------- base58, addresses, associated token accounts ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58dec(str) { let n = 0n; for (const ch of str) { const i = B58.indexOf(ch); if (i < 0) throw new Error('b58'); n = n * 58n + BigInt(i); } const out = []; while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; } for (const ch of str) { if (ch === '1') out.unshift(0); else break; } return Buffer.from(out); }
function b58enc(buf) { let n = 0n; for (const b of buf) n = n * 256n + BigInt(b); let o = ''; while (n > 0n) { o = B58[Number(n % 58n)] + o; n /= 58n; } for (const b of buf) { if (b === 0) o = '1' + o; else break; } return o; }
const isWallet = (s) => { if (typeof s !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false; try { return b58dec(s).length === 32; } catch (e) { return false; } };
const isSig = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s);
const shortW = (a) => a.slice(0, 4) + '…' + a.slice(-4);
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const P = (1n << 255n) - 19n, modp = (a) => ((a % P) + P) % P;
const powp = (b, e) => { let r = 1n; b = modp(b); while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; };
const D = modp(-121665n * powp(121666n, P - 2n));
function onCurve(buf) { let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? buf[i] & 127 : buf[i]); if (y >= P) return false;
  const y2 = (y * y) % P, u = modp(y2 - 1n), v = modp(D * y2 + 1n), x = (u * powp(v, 3n) % P) * powp(u * powp(v, 7n), (P - 5n) / 8n) % P, vx2 = (v * x % P) * x % P; return vx2 === u || vx2 === modp(-u); }
function ataAddress(owner, mint, program) { const seeds = [b58dec(owner), b58dec(program), b58dec(mint)];
  for (let bump = 255; bump >= 0; bump--) { const h = crypto.createHash('sha256').update(Buffer.concat([...seeds, Buffer.from([bump]), b58dec(ATA_PROGRAM), Buffer.from('ProgramDerivedAddress')])).digest(); if (!onCurve(h)) return b58enc(h); }
  throw new Error('no token account address'); }

// ---------- state ----------
// wallet: on, from (joined at), low (lowest balance this epoch), bal (last balance read), earned (unclaimed rewards), claimed
let db = { mint: '', dec: 6, program: TOKEN_PROGRAMS[0], index: 1, epoch: 0, epochStart: 0, lastScale: 1, wallets: {}, claims: [], tape: [], paidOut: 0 };
function loadDb() { for (const p of [DATA_PATH, DATA_PATH + '.bak']) { if (!fs.existsSync(p)) continue; try { db = Object.assign(db, JSON.parse(fs.readFileSync(p, 'utf8'))); return; } catch (e) { console.error('could not read ' + p + ': ' + e.message); } }
  if (fs.existsSync(DATA_PATH)) { console.error('data file exists but is unreadable; refusing to start over it'); process.exit(1); } }
loadDb();
function saveNow() { try { fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true }); const tmp = DATA_PATH + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); try { fs.copyFileSync(DATA_PATH, DATA_PATH + '.bak'); } catch (e) {} fs.renameSync(tmp, DATA_PATH); } catch (e) { console.error('SAVE FAILED: ' + e.message); } }
let saveT = null; const save = () => { if (!saveT) saveT = setTimeout(() => { saveT = null; saveNow(); }, 500); };
let PAUSED = E.PAUSED === '1', LIVE_PRICE = 0;
const POOL = { held: 0, at: 0 }, CHAIN = { slot: 0, ok: false };
const floor6 = (n) => Math.floor(n * 1e6 + 1e-4) / 1e6;
function tape(type, w, amount, tx) { db.tape.unshift({ t: Date.now(), type, w: w ? shortW(w) : '', amount, tx }); db.tape.length = Math.min(60, db.tape.length); }

async function setMint(mint) {
  const r = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]), a = r && r.value;
  if (!a || !TOKEN_PROGRAMS.includes(a.owner) || !a.data.parsed || a.data.parsed.type !== 'mint') throw new Error('not a token mint on Solana');
  if (db.mint && db.mint !== mint && Object.values(db.wallets).some((w) => w.earned > 0)) throw new Error('rewards are already owed in ' + db.mint);
  if (db.mint !== mint) { ATA.clear(); db.epochStart = Date.now(); db.epoch = 0; db.index = 1; }
  db.mint = mint; db.dec = a.data.parsed.info.decimals; db.program = a.owner; saveNow();
}
// ---------- balances: up to 100 token accounts per call, all read at the same slot ----------
const ATA = new Map();
const ataOf = (w) => { let a = ATA.get(w); if (!a) { a = ataAddress(w, db.mint, db.program); ATA.set(w, a); } return a; };
async function balances(owners) {
  const out = new Map(), chunks = []; for (let i = 0; i < owners.length; i += 100) chunks.push(owners.slice(i, i + 100));
  for (const c of chunks) {
    const r = await rpc('getMultipleAccounts', [c.map(ataOf), { encoding: 'base64', commitment: 'confirmed' }]);
    if (!r || !Array.isArray(r.value) || r.value.length !== c.length) throw new Error('bad balance response');
    CHAIN.slot = r.context.slot;
    r.value.forEach((a, i) => { let n = 0; if (a && a.owner === db.program) { const b = Buffer.from(a.data[0], 'base64'); if (b.length >= 72 && b58enc(b.subarray(0, 32)) === db.mint && b58enc(b.subarray(32, 64)) === c[i]) n = Number(b.readBigUInt64LE(64)) / 10 ** db.dec; } out.set(c[i], n); });
  }
  CHAIN.ok = true; return out;
}
const active = () => Object.entries(db.wallets).filter(([, w]) => w.on);
const unpaid = () => db.claims.filter((c) => c.status !== 'paid').reduce((s, c) => s + c.amount, 0);
const owed = () => Object.values(db.wallets).reduce((s, w) => s + w.earned, 0) + unpaid();
const free = () => Math.max(0, POOL.held - owed());
// lowest balance wins: selling or moving tokens lowers this epoch's reward, buying more counts from the next epoch
async function sample() {
  if (!db.mint) return; const list = active().map(([a]) => a), asked = REWARDS_WALLET ? [REWARDS_WALLET, ...list] : list;
  if (!asked.length) return; const m = await balances(asked);
  if (REWARDS_WALLET) { POOL.held = m.get(REWARDS_WALLET); POOL.at = Date.now(); }
  for (const a of list) { const w = db.wallets[a], b = m.get(a); w.bal = b; w.low = Math.min(w.low, b); }
  save();
}
// closes every finished epoch. Call only after a successful sample().
function settle(now = Date.now()) {
  if (!db.mint) return 0; let n = 0; const len = REBASE_SEC * 1000;
  while (now - db.epochStart >= len && n < 5000) {
    const end = db.epochStart + len, due = [];
    let want = 0;
    for (const [, w] of active()) { const frac = Math.max(0, Math.min(1, (end - Math.max(w.from, db.epochStart)) / len)), r = (w.low + w.earned) * RATE * frac; if (r > 0) { due.push([w, r]); want += r; } }
    const scale = want > 0 ? Math.min(1, free() / want) : 0; let paid = 0;
    for (const [w, r] of due) { const x = floor6(r * scale); w.earned = floor6(w.earned + x); paid += x; }
    for (const [, w] of active()) w.low = w.bal;
    if (want > 0) { db.index *= 1 + RATE * scale; db.lastScale = scale; }
    db.epoch++; db.epochStart = end; n++; if (paid > 0) tape('rebase', '', floor6(paid));
  }
  if (n) saveNow(); return n;
}

// ---------- signed sessions (Phantom signMessage, ed25519) ----------
const SPKI = Buffer.from('302a300506032b6570032100', 'hex'), SESS = new Map();
const sessionMsg = (w, exp) => ['sOHM staking', 'Wallet: ' + w, 'Expires: ' + exp, 'Signing is free. It moves no funds and approves no spending.'].join('\n');
function requireSess(w, auth) {
  if (!auth || !auth.sig || !auth.exp) throw 'sign in with your wallet first';
  const exp = +auth.exp; if (!(exp > Date.now())) throw 'session expired, sign in again'; if (exp > Date.now() + 8 * 864e5) throw 'bad session';
  const key = w + ':' + exp + ':' + auth.sig; if (SESS.has(key)) return; let ok = false;
  try { const sig = b58dec(String(auth.sig).slice(0, 100)); ok = sig.length === 64 && crypto.verify(null, Buffer.from(sessionMsg(w, exp)), crypto.createPublicKey({ key: Buffer.concat([SPKI, b58dec(w)]), format: 'der', type: 'spki' }), sig); } catch (e) {}
  if (!ok) throw 'signature is not from this wallet'; if (SESS.size > 5000) SESS.clear(); SESS.set(key, 1);
}

// ---------- views ----------
const nextIn = () => (db.mint ? Math.max(0, REBASE_SEC - (Date.now() - db.epochStart) / 1000) : REBASE_SEC);
function metrics() {
  const act = active(), staked = act.reduce((s, [, w]) => s + w.low, 0), earning = act.reduce((s, [, w]) => s + w.low + w.earned, 0), f = free(), o = owed();
  const funded = !!db.mint && f >= Math.max(1, earning * RATE), apy = (Math.pow(1 + RATE, EPOCHS_YR) - 1) * 100;
  return { live: !!db.mint, mint: db.mint, apy: db.mint && !funded ? 0 : apy, targetApy: apy, rate: funded ? RATE : 0, targetRate: RATE, funded, index: db.index, epoch: db.epoch, rebaseSec: REBASE_SEC, nextRebaseIn: nextIn(),
    totalStaked: staked, stakers: act.length, ratio: staked / TOTAL_SUPPLY, price: LIVE_PRICE || null, marketCap: LIVE_PRICE ? LIVE_PRICE * TOTAL_SUPPLY : null,
    rewardsWallet: REWARDS_WALLET, pool: { held: POOL.held, owed: o, free: f, covered: o > 0 ? POOL.held / o : 1, paidOut: db.paidOut },
    runwayDays: funded && earning > 0 ? Math.log(1 + f / earning) / Math.log(1 + RATE) * REBASE_SEC / 86400 : null, slot: CHAIN.slot, paused: PAUSED,
    leaderboard: act.map(([a, w]) => ({ wallet: shortW(a), staked: w.low, share: staked ? w.low / staked : 0 })).filter((x) => x.staked > 0).sort((a, b) => b.staked - a.staked).slice(0, 8), tape: db.tape.slice(0, 14) };
}
function account(a) {
  const w = db.wallets[a] || { on: false, low: 0, bal: 0, earned: 0, claimed: 0, from: 0 };
  const frac = w.on && db.mint ? Math.max(0, Math.min(1, 1 - Math.max(0, w.from - db.epochStart) / (REBASE_SEC * 1000))) : 0;
  return { wallet: a, on: w.on, counted: w.on ? w.low : 0, balance: w.bal, earned: w.earned, claimed: w.claimed, nextReward: w.on ? (w.low + w.earned) * RATE * frac * Math.min(1, free() / Math.max(1e-9, active().reduce((s, [, x]) => s + x.low + x.earned, 0) * RATE)) : 0,
    claims: db.claims.filter((c) => c.wallet === a).slice(-5).reverse().map((c) => ({ amount: c.amount, status: c.status, sig: c.sig || '', t: c.t })) };
}
// a payout counts as paid only when Solana shows the tokens arriving in the staker's wallet
async function checkPayouts() {
  for (const c of db.claims.filter((x) => x.status === 'sent').slice(0, 20)) { try {
    const tx = await rpc('getTransaction', [c.sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]); if (!tx || !tx.meta) continue;
    if (tx.meta.err) { c.status = 'pending'; c.sig = ''; save(); continue; }
    const net = (l) => (l || []).filter((b) => b.mint === db.mint && b.owner === c.wallet).reduce((s, b) => s + Number(b.uiTokenAmount.amount), 0) / 10 ** db.dec;
    if (net(tx.meta.postTokenBalances) - net(tx.meta.preTokenBalances) >= c.amount * 0.999) { c.status = 'paid'; db.paidOut = floor6(db.paidOut + c.amount); const w = db.wallets[c.wallet]; if (w) w.claimed = floor6(w.claimed + c.amount); tape('paid', c.wallet, c.amount, c.sig); save(); }
  } catch (e) {} }
}
async function pollPrice() { if (!db.mint) return; try { const j = await (await fetch('https://api.dexscreener.com/latest/dex/tokens/' + db.mint, { signal: AbortSignal.timeout(10000) })).json();
  const p = (j.pairs || []).filter((x) => x.chainId === 'solana' && x.baseToken && x.baseToken.address === db.mint && +x.priceUsd > 0).sort((a, b) => ((b.liquidity || {}).usd || 0) - ((a.liquidity || {}).usd || 0))[0]; if (p) LIVE_PRICE = +p.priceUsd; } catch (e) {} }

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PAGES = { '/': 'landing.html', '/app': 'index.html', '/docs': 'docs.html' };
function serve(req, res) {
  let u; try { u = decodeURIComponent(req.url.split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
  if (u.length > 1) u = u.replace(/\/$/, '');
  const base = path.join(ROOT, 'client'), f = path.normalize(path.join(base, PAGES[u] || u)); if (!f.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, b) => { if (e) { res.writeHead(404); return res.end('not found'); } const ext = path.extname(f); res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    const host = /^[a-z0-9.:-]+$/i.test(req.headers.host || '') ? req.headers.host : 'localhost'; res.end(ext === '.html' ? b.toString('utf8').replace(/__SITE__/g, SITE_URL || 'https://' + host) : b); });
}
const json = (res, o, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e4) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}') || {}); } catch (e) { r({}); } }); req.on('error', () => r({})); });
const isAdmin = (req) => { const k = String(req.headers['x-admin-key'] || ''), h = (s) => crypto.createHash('sha256').update(s).digest(); return !!ADMIN_KEY && crypto.timingSafeEqual(h(k), h(ADMIN_KEY)); };

async function api(req, res, u) {
  if (u === '/api/health') return json(res, { ok: true, epoch: db.epoch, chain: CHAIN.ok });
  if (u === '/api/config') return json(res, { mint: db.mint, decimals: db.dec, rewardsWallet: REWARDS_WALLET, minStake: MIN_STAKE, minClaim: MIN_CLAIM, rebaseSec: REBASE_SEC, x: X_URL, github: GITHUB_URL, explorer: 'https://solscan.io' });
  if (u === '/api/metrics') return json(res, metrics());
  if (u === '/api/session') { const w = new URL(req.url, 'http://x').searchParams.get('wallet'); if (!isWallet(w)) return json(res, { error: 'bad wallet' }); const exp = Date.now() + 7 * 864e5; return json(res, { exp, message: sessionMsg(w, exp) }); }
  if (req.method !== 'POST') return json(res, { error: 'not found' }, 404);
  const d = await body(req);
  if (u.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json(res, { error: 'no' }, 403);
    if (u === '/api/admin/mint') { if (!isWallet(d.mint)) return json(res, { error: 'mint must be a Solana address' }); try { await setMint(d.mint); await sample().catch(() => {}); pollPrice(); return json(res, { ok: true, mint: db.mint, decimals: db.dec, program: db.program, rewardsWallet: REWARDS_WALLET, held: POOL.held }); } catch (e) { return json(res, { error: e.message }); } }
    if (u === '/api/admin/pause') { PAUSED = d.on !== false; return json(res, { ok: true, paused: PAUSED }); }
    if (u === '/api/admin/claims') return json(res, { mint: db.mint, decimals: db.dec, program: db.program, rewardsWallet: REWARDS_WALLET, claims: db.claims.filter((c) => c.status !== 'paid') });
    // recorded BEFORE the payout is broadcast, so a crash can never lead to a second payment
    if (u === '/api/admin/sent') { const c = db.claims.find((x) => x.id === d.id); if (!c || c.status !== 'pending' || !isSig(d.sig)) return json(res, { error: 'claim is not pending' }); c.status = 'sent'; c.sig = d.sig; c.lastValid = +d.lastValid || 0; saveNow(); return json(res, { ok: true }); }
    // releases a payout that never landed: only once its blockhash has expired and Solana has no record of it
    if (u === '/api/admin/release') { const c = db.claims.find((x) => x.id === d.id); if (!c || c.status !== 'sent') return json(res, { error: 'claim is not in flight' });
      try { const h = await rpc('getBlockHeight', [{ commitment: 'finalized' }]); if (!c.lastValid || h <= c.lastValid + 150) return json(res, { error: 'still inside its valid window' });
        const st = (await rpc('getSignatureStatuses', [[c.sig], { searchTransactionHistory: true }])).value[0]; if (st) return json(res, { error: 'found on chain' }); } catch (e) { return json(res, { error: 'rpc unavailable' }); }
      c.status = 'pending'; c.sig = ''; saveNow(); return json(res, { ok: true }); }
    return json(res, { error: 'not found' }, 404);
  }
  if (!isWallet(d.wallet)) return json(res, { error: 'connect a Solana wallet' });
  if (u === '/api/account') { const a = account(d.wallet); if (!a.on && db.mint) try { a.balance = (await balances([d.wallet])).get(d.wallet); } catch (e) { a.balance = null; } return json(res, a); }
  try { requireSess(d.wallet, d.auth); } catch (e) { return json(res, { error: String(e), auth: true }); }
  if (u === '/api/stake') {
    if (!db.mint) return json(res, { error: 'staking opens the moment $sOHM launches' }); if (PAUSED) return json(res, { error: 'new stakes are paused right now' });
    let b; try { b = (await balances([d.wallet])).get(d.wallet); } catch (e) { return json(res, { error: 'Solana is busy, try again in a moment' }); }
    const had = db.wallets[d.wallet]; if (had && had.on) return json(res, { ok: true, already: true, ...account(d.wallet) });
    if (b < MIN_STAKE) return json(res, { error: 'hold at least ' + MIN_STAKE.toLocaleString('en-US') + ' sOHM to stake (this wallet holds ' + Math.floor(b).toLocaleString('en-US') + ')' });
    db.wallets[d.wallet] = Object.assign(had || { earned: 0, claimed: 0 }, { on: true, from: Date.now(), low: b, bal: b }); tape('stake', d.wallet, b); saveNow(); return json(res, { ok: true, ...account(d.wallet) });
  }
  const w = db.wallets[d.wallet];
  if (u === '/api/unstake') { if (!w || !w.on) return json(res, { error: 'this wallet is not staking' }); tape('unstake', d.wallet, w.low); w.on = false; saveNow(); return json(res, { ok: true, ...account(d.wallet) }); }
  if (u === '/api/claim') {
    const amt = w ? floor6(w.earned) : 0; if (amt < MIN_CLAIM) return json(res, { error: 'nothing to claim yet (minimum ' + MIN_CLAIM + ' sOHM)' });
    if (POOL.held - unpaid() < amt) return json(res, { error: 'the rewards wallet cannot cover this claim right now; your rewards stay on the ledger' });
    w.earned = 0; db.claims.push({ id: crypto.randomUUID(), wallet: d.wallet, amount: amt, t: Date.now(), status: 'pending' }); tape('claim', d.wallet, amt); saveNow(); return json(res, { ok: true, amount: amt, ...account(d.wallet) });
  }
  return json(res, { error: 'not found' }, 404);
}
const server = http.createServer((req, res) => { const u = req.url.split('?')[0]; if (!u.startsWith('/api/')) return serve(req, res); api(req, res, u).catch((e) => { console.error(e); if (!res.headersSent) json(res, { error: 'server error' }, 500); }); });

let busy = false, lastSample = 0, gap = 0;
async function tick() {
  if (busy || !db.mint) return; const due = Date.now() - db.epochStart >= REBASE_SEC * 1000;
  if (!due && Date.now() - lastSample < gap) return; if (due && Date.now() - lastSample < Math.min(15000, gap)) return;
  busy = true; lastSample = Date.now(); gap = SAMPLE_SEC * 1000 * (0.5 + Math.random());   // irregular, so balances can't be timed
  try { await sample(); if (due) settle(); await checkPayouts(); } catch (e) { CHAIN.ok = false; gap = Math.min(gap, 15000); } finally { busy = false; }
}
async function start() {
  if (REWARDS_WALLET && !isWallet(REWARDS_WALLET)) { console.error('REWARDS_WALLET is not a Solana address'); process.exit(1); }
  await new Promise((r) => server.listen(PORT, r)); console.log('sOHM on :' + PORT);
  const boot = async () => { if (E.SOHM_MINT && E.SOHM_MINT !== db.mint) try { await setMint(E.SOHM_MINT); } catch (e) { console.error('SOHM_MINT: ' + e.message); setTimeout(boot, 15000).unref(); } }; await boot();
  setInterval(tick, 1000).unref(); setInterval(pollPrice, 20000).unref(); pollPrice();
  const slot = async () => { try { CHAIN.slot = await rpc('getSlot', [{ commitment: 'confirmed' }]); CHAIN.ok = true; } catch (e) {} }; slot(); setInterval(slot, 20000).unref();
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { saveNow(); process.exit(0); });
}
if (require.main === module) start();
module.exports = { start, server, sample, settle, balances, ataAddress, setMint, sessionMsg, metrics, account, b58enc, b58dec, checkPayouts, state: () => db, pool: POOL };
