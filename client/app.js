// sOHM app: wallet-held staking. The only thing it ever asks Phantom for is a message signature.
(function () {
  const $ = (id) => document.getElementById(id), T = (id, v) => { $(id).textContent = v; };
  let M = null, A = null, C = {}, t0 = 0, busy = false, wallet = localStorage.getItem('sohm_wallet') || '';
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const b58enc = (bytes) => { let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let o = ''; while (n > 0n) { o = B58[Number(n % 58n)] + o; n /= 58n; } for (const b of bytes) { if (b === 0) o = '1' + o; else break; } return o; };
  const tok = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? Math.round(n).toLocaleString('en-US') : (+n).toFixed(2);
  const full = (n) => (+n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const px = (n) => !(n > 0) ? '—' : '$' + (n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(4) : n.toFixed(Math.min(12, 2 - Math.floor(Math.log10(n)))));
  const usd = (n) => '$' + (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(2));
  const short = (a) => a.slice(0, 4) + '…' + a.slice(-4), days = (d) => d == null ? '—' : d > 999 ? '999+ days' : d.toFixed(1) + ' days';
  const ago = (t) => { const s = Math.max(1, (Date.now() - t) / 1000); return s < 60 ? Math.floor(s) + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
  const clock = (s) => { s = Math.max(0, Math.floor(s)); return Math.floor(s / 3600) + ':' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  function toast(t, err) { const e = $('toast'); e.textContent = t; e.className = 'toast show' + (err ? ' err' : ''); clearTimeout(e._t); e._t = setTimeout(() => (e.className = 'toast'), 4200); }
  const errText = (e) => { const m = (e && e.message) || String(e || ''); return (e && e.code === 4001) || /reject|denied|cancel/i.test(m) ? 'Signature declined in your wallet' : m.slice(0, 160) || 'Wallet error'; };
  const post = async (u, b) => { try { return await (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json(); } catch (e) { return { error: 'Could not reach the server, try again' }; } };

  const VIEWS = ['dash', 'stake', 'calc'];
  function show(v) { VIEWS.forEach((s) => $(s).classList.toggle('hide', s !== v)); document.querySelectorAll('.tab[data-view]').forEach((x) => x.classList.toggle('on', x.dataset.view === v)); history.replaceState(null, '', '#' + v); }
  document.querySelectorAll('[data-view]').forEach((t) => t.addEventListener('click', (e) => { e.preventDefault(); show(t.dataset.view); scrollTo(0, 0); }));
  const fromHash = () => { const v = location.hash.slice(1); if (VIEWS.includes(v)) show(v); }; fromHash(); addEventListener('hashchange', fromHash);

  // ---- Phantom ----
  const sol = () => (window.phantom && window.phantom.solana) || (window.solana && window.solana.isPhantom ? window.solana : null);
  const AKEY = () => 'sohm_auth_' + wallet;
  function setWallet(a) { wallet = a || ''; A = null; if (wallet) localStorage.setItem('sohm_wallet', wallet); else localStorage.removeItem('sohm_wallet'); render(); if (wallet) loadAccount(); }
  function getPhantom() { const m = document.createElement('div'); m.className = 'wpick'; const here = encodeURIComponent(location.href), ref = encodeURIComponent(location.origin);
    m.innerHTML = '<div class="wbox2" role="dialog" aria-label="Connect a wallet"><div class="pt">Phantom not found</div><div class="psub">sOHM staking uses Phantom to sign one free message.</div><a class="wopt" target="_blank" rel="noopener" href="https://phantom.app/download">Get Phantom ↗</a>' + (/Android|iPhone|iPad/i.test(navigator.userAgent) ? '<a class="wopt" href="https://phantom.app/ul/browse/' + here + '?ref=' + ref + '">Open in the Phantom app ↗</a>' : '') + '<button class="cx">Close</button></div>';
    m.onclick = (e) => { if (e.target === m || e.target.closest('.cx,a')) m.remove(); }; document.body.appendChild(m); }
  async function connect() { const ph = sol(); if (!ph) { getPhantom(); return false; } try { const r = await ph.connect(); setWallet((r && r.publicKey ? r.publicKey : ph.publicKey).toString()); return true; } catch (e) { toast(errText(e), true); return false; } }
  async function signIn() {
    try { const x = JSON.parse(localStorage.getItem(AKEY()) || 'null'); if (x && x.exp > Date.now() + 6e4) return x; } catch (e) {}
    const ph = sol(); if (!ph) { getPhantom(); return null; }
    try { if (!ph.publicKey) await ph.connect(); if (ph.publicKey.toString() !== wallet) { setWallet(ph.publicKey.toString()); }
      const m = await (await fetch('/api/session?wallet=' + wallet)).json(); if (m.error) throw new Error(m.error);
      const r = await ph.signMessage(new TextEncoder().encode(m.message), 'utf8'), auth = { exp: m.exp, sig: b58enc(new Uint8Array(r.signature || r)) }; localStorage.setItem(AKEY(), JSON.stringify(auth)); return auth;
    } catch (e) { toast(errText(e), true); return null; }
  }
  $('connectBtn').onclick = async () => { if (!wallet) return connect(); localStorage.removeItem(AKEY()); setWallet(''); try { await sol().disconnect(); } catch (e) {} toast('Wallet disconnected. If you were staking, you still are.'); };
  setTimeout(() => { const ph = sol(); if (!ph) return; if (wallet) ph.connect({ onlyIfTrusted: true }).then((r) => { const k = (r.publicKey || ph.publicKey).toString(); if (k !== wallet) setWallet(k); }).catch(() => {}); if (ph.on) ph.on('accountChanged', (k) => setWallet(k ? k.toString() : '')); }, 400);

  async function act(url, done) { if (busy) return; busy = true; render(); try { if (!wallet && !(await connect())) return; const auth = await signIn(); if (!auth) return; const r = await post(url, { wallet, auth }); if (r.error) { if (r.auth) localStorage.removeItem(AKEY()); return toast(r.error, true); } A = r; toast(done(r)); loadMetrics(); } finally { busy = false; render(); } }
  $('stakeBtn').onclick = () => { if (!wallet) return connect(); act('/api/stake', (r) => 'Staked. ' + tok(r.counted) + ' sOHM is earning from your wallet (3,3)'); };
  $('claimBtn').onclick = () => act('/api/claim', (r) => tok(r.amount) + ' sOHM claimed. It will be sent from the rewards wallet.');
  $('stopBtn').onclick = () => { if (confirm("Stop staking? This epoch's reward is skipped. Rewards you already earned stay claimable.")) act('/api/unstake', () => 'Staking stopped. Earned rewards stay claimable.'); };

  // ---- data ----
  async function loadMetrics() { try { M = await (await fetch('/api/metrics')).json(); t0 = Date.now(); render(); } catch (e) {} }
  async function loadAccount() { if (!wallet || busy) return; const w = wallet, r = await post('/api/account', { wallet: w }); if (!r.error && w === wallet) { A = r; render(); } }
  function render() {
    const b = $('connectBtn'); b.textContent = wallet ? short(wallet) : 'Connect'; b.classList.toggle('connected', !!wallet); b.title = wallet ? 'Disconnect' : '';
    const on = !!(A && A.on), live = !!(M && M.live);
    $('stakeBtn').hidden = on; $('stakeBtn').disabled = busy || (!!wallet && !live); T('stakeBtn', !wallet ? 'Connect Phantom' : busy ? 'Waiting for your wallet…' : live ? 'Stake with a free signature' : 'Opens at launch');
    $('claimBtn').hidden = !(A && A.earned >= (C.minClaim || 1)); $('stopBtn').hidden = !on; $('claimBtn').disabled = $('stopBtn').disabled = busy;
    T('yEarned', A ? full(A.earned) + ' sOHM' : '—'); T('yState', !wallet ? 'Connect your wallet to see your position.' : !A ? 'Reading your wallet…' : on ? 'Staking. Your sOHM is in your own wallet.' : 'Not staking yet.');
    T('yBal', A && live ? (A.balance == null ? '—' : tok(A.balance) + ' sOHM') : '—'); T('yCount', on ? tok(A.counted) + ' sOHM' : '—'); T('yNext', on ? '+' + tok(A.nextReward) + ' sOHM' : '—'); T('yClaimed', A ? tok(A.claimed) + ' sOHM' : '—');
    const cl = $('claims'); cl.replaceChildren(); if (A && A.claims && A.claims.length) { const h = document.createElement('div'); h.className = 'rows'; for (const c of A.claims) { const r = document.createElement('div'); r.className = 'row'; const s = document.createElement('span'), v = document.createElement('b'); s.textContent = 'Claim · ' + tok(c.amount) + ' sOHM'; if (c.sig) { const a = document.createElement('a'); a.href = 'https://solscan.io/tx/' + c.sig; a.target = '_blank'; a.rel = 'noopener'; a.textContent = (c.status === 'paid' ? 'paid' : 'confirming') + ' ↗'; v.append(a); } else v.textContent = 'queued'; r.append(s, v); h.append(r); } cl.append(h); }
    if (!M) return;
    const apy = Math.round(M.apy).toLocaleString('en-US') + '%'; T('mApy', apy); T('yApy', apy); T('mNote', !live ? 'starts at launch · compounds every 8 hours' : M.funded ? 'compounds every 8 hours, while rewards last' : 'rebases start when the rewards wallet is funded');
    T('mEpoch', M.epoch); T('mIndex', M.index.toFixed(6)); T('mRate', +(M.targetRate * 100).toFixed(2) + '%'); T('mRunway', days(M.runwayDays));
    $('pre').hidden = live && !M.paused; if (M.paused) T('pre', 'New stakes are paused right now. Existing stakes keep earning.');
    if (live) { T('caV', M.mint); $('ca').classList.remove('pre'); $('caCopy').hidden = false; T('mPrice', px(M.price)); T('mMc', M.marketCap ? 'market cap ' + usd(M.marketCap) : 'waiting for the first pool'); T('mStaked', tok(M.totalStaked)); T('mRatio', (M.ratio * 100).toFixed(2) + "% of supply, in holders' wallets"); T('mStakers', M.stakers);
      T('pHeld', tok(M.pool.held) + ' sOHM'); T('pOwed', tok(M.pool.owed) + ' sOHM'); T('pFree', tok(M.pool.free) + ' sOHM'); T('pCov', M.pool.owed ? (M.pool.covered >= 1 ? 'fully' : (M.pool.covered * 100).toFixed(1) + '%') : 'nothing owed'); T('pPaid', tok(M.pool.paidOut) + ' sOHM'); }
    if (M.rewardsWallet) { $('poolLink').hidden = false; $('poolLink').href = 'https://solscan.io/account/' + M.rewardsWallet; }
    const L = { stake: ['STAKE', 'up'], unstake: ['STOP', 'dn'], rebase: ['REBASE', 'ac'], claim: ['CLAIM', 'ac'], paid: ['PAID', 'up'] };
    if (M.tape.length) $('tape').innerHTML = M.tape.map((e) => `<div class="trow"><span class="side ${L[e.type][1]}">${L[e.type][0]}</span><span class="mono">${e.tx ? `<a href="https://solscan.io/tx/${e.tx}" target="_blank" rel="noopener">${e.w} ↗</a>` : e.w || 'all stakers'}</span><span class="mono r">${tok(e.amount)} sOHM</span><span class="mut r">${ago(e.t)}</span></div>`).join('');
    $('lb').hidden = !M.leaderboard.length; $('lbRows').innerHTML = M.leaderboard.map((x, i) => `<div class="row"><span><span class="rk">${i + 1}</span> <b class="mono">${x.wallet}</b></span><b class="tl">${tok(x.staked)} · ${(x.share * 100).toFixed(1)}%</b></div>`).join('');
    calc();
  }
  function calc() { if (!M) return; const amt = Math.max(0, parseFloat($('calcAmt').value.replace(/,/g, '')) || 0), d = +$('calcDays').value; T('calcDaysL', d);
    const others = M.totalStaked + M.pool.owed, cap = M.live && M.pool.free > 0 && others + amt > 0 ? Math.log(1 + M.pool.free / (others + amt)) / Math.log(1 + M.targetRate) * M.rebaseSec / 86400 : null, used = cap == null ? d : Math.min(d, cap), out = amt * Math.pow(1 + M.targetRate, used * 86400 / M.rebaseSec);
    T('cOut', tok(out)); T('cMult', amt ? (out / amt).toFixed(2) + '× your sOHM' : '—'); T('cGain', '+' + tok(out - amt)); T('cUsd', M.price ? usd(out * M.price) : '—'); T('cPx', M.price ? px(M.price) + ' per sOHM' : 'after launch');
    T('cNote', M.live && !M.funded ? 'The rewards wallet is not funded right now, so rebases are not paying. This shows the 1% rate once it is.' : cap == null ? 'Assumes the rewards wallet lasts the whole period. After launch this stops at the real pool size.' : cap < d ? 'With you added, today\'s pool lasts about ' + cap.toFixed(1) + ' days, so the projection stops there.' : 'Holds today\'s stake and rate constant. The dollar value moves with the sOHM price.'); }
  $('calcAmt').oninput = $('calcDays').oninput = calc;
  $('caCopy').onclick = async () => { try { await navigator.clipboard.writeText(M.mint); T('caCopy', 'Copied'); setTimeout(() => T('caCopy', 'Copy'), 1200); } catch (e) { toast('Could not copy, select the address instead', true); } };
  setInterval(() => { if (!M) return; if (!M.live) { T('mRebase', 'soon'); T('yRebase', 'at launch'); return; } const n = M.nextRebaseIn - (Date.now() - t0) / 1000; T('mRebase', n > 0 ? clock(n) : 'now'); T('yRebase', n > 0 ? clock(n) : 'rebasing now'); $('ring').style.setProperty('--p', Math.min(1, 1 - Math.max(0, n) / M.rebaseSec) * 360 + 'deg'); }, 250);
  fetch('/api/config').then((r) => r.json()).then((c) => { C = c; for (const [k, v] of [['x', c.x], ['gh', c.github]]) document.querySelectorAll('[data-' + k + ']').forEach((a) => { if (v) { a.href = v; a.hidden = false; } }); }).catch(() => {});
  render(); loadMetrics(); loadAccount(); setInterval(loadMetrics, 6000); setInterval(loadAccount, 12000);
})();
