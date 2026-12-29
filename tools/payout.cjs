// Pays claimed rewards from the rewards wallet. Run it on your own PC; the key never goes to the server.
//   node tools/payout.cjs            lists what is owed, sends nothing
//   node tools/payout.cjs --send     signs and sends the payouts
// Needs: SITE (site URL), ADMIN_KEY_FILE, and for --send KEY_FILE (text file with the rewards wallet's private key as Phantom exports it).
'use strict';
const fs = require('fs'), crypto = require('crypto');
process.env.DATA_PATH = process.env.DATA_PATH || require('path').join(require('os').tmpdir(), 'sohm-payout-unused.json');
const { b58dec, b58enc, ataAddress } = require('../server/index.js');
const need = (k) => { if (!process.env[k]) { console.error('set ' + k); process.exit(1); } return process.env[k]; };
const SITE = need('SITE').replace(/\/$/, ''), ADMIN = fs.readFileSync(need('ADMIN_KEY_FILE'), 'utf8').trim(), SEND = process.argv.includes('--send');
const RPC = (process.env.SOL_RPCS || 'https://api.mainnet-beta.solana.com').split(',')[0], ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', SYS = '11111111111111111111111111111111';
const rpc = async (method, params) => { const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; };
const admin = async (p, b = {}) => { const j = await (await fetch(SITE + '/api/admin/' + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': ADMIN }, body: JSON.stringify(b) })).json(); if (j.error) throw new Error(j.error); return j; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
(async () => {
  const q = await admin('claims'); let list = q.claims;
  for (const c of list.filter((x) => x.status === 'sent')) { try { await admin('release', { id: c.id }); c.status = 'pending'; console.log('retrying a payout that never landed: ' + c.amount + ' to ' + c.wallet); } catch (e) { console.log('in flight: ' + c.amount + ' to ' + c.wallet + ' (' + e.message + ')'); } }
  list = list.filter((c) => c.status === 'pending'); console.log(list.length + ' to pay, ' + list.reduce((s, c) => s + c.amount, 0).toLocaleString('en-US') + ' sOHM in total');
  for (const c of list) console.log('  ' + c.amount + '  ' + c.wallet);
  if (!SEND || !list.length) return SEND || console.log('Nothing sent. Add --send to pay these.');
  const secret = b58dec(fs.readFileSync(need('KEY_FILE'), 'utf8').trim()); if (secret.length !== 64) throw new Error('KEY_FILE is not a Phantom private key');
  const me = b58enc(secret.subarray(32)); if (me !== q.rewardsWallet) throw new Error('that key belongs to ' + me + ', not to the rewards wallet');
  const key = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), secret.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  for (const c of list) {
    const { blockhash, lastValidBlockHeight } = (await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value;
    const [i, f = ''] = c.amount.toFixed(6).split('.'), units = BigInt(i) * 10n ** BigInt(q.decimals) + BigInt((f + '0'.repeat(q.decimals)).slice(0, q.decimals) || '0');
    const keys = [me, ataAddress(me, q.mint, q.program), ataAddress(c.wallet, q.mint, q.program), c.wallet, q.mint, SYS, q.program, ATA_PROGRAM].map(b58dec);
    const msg = Buffer.concat([Buffer.from([1, 0, 5, 8]), ...keys, b58dec(blockhash), Buffer.from([2, 7, 6, 0, 2, 3, 4, 5, 6, 1, 1, 6, 4, 1, 4, 2, 0, 10, 12]), u64(units), Buffer.from([q.decimals])]);
    const sig = crypto.sign(null, msg, key), tx = Buffer.concat([Buffer.from([1]), sig, msg]).toString('base64');
    const sim = await rpc('simulateTransaction', [tx, { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }]); if (sim.value.err) { console.log('skipped ' + c.wallet + ': ' + JSON.stringify(sim.value.err)); continue; }
    await admin('sent', { id: c.id, sig: b58enc(sig), lastValid: lastValidBlockHeight });
    await rpc('sendTransaction', [tx, { encoding: 'base64', maxRetries: 10 }]); console.log('paid ' + c.amount + ' to ' + c.wallet + '  https://solscan.io/tx/' + b58enc(sig));
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
