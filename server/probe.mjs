#!/usr/bin/env node
/**
 * Checks that a CAMLINK relay speaks the room protocol correctly.
 * Works against either implementation (Node or Cloudflare), local or deployed:
 *
 *   node server/probe.mjs ws://127.0.0.1:8787
 *   node server/probe.mjs wss://camlink-relay.<you>.workers.dev
 *
 * Needs Node 22 or later (built-in WebSocket). Exits non-zero if any check fails.
 */
const base = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^wss?:\/\//.test(base)) {
  console.error('usage: node server/probe.mjs <ws:// or wss:// relay URL>');
  process.exit(2);
}
const room = (n) => `${base}/v1/room/${n}`;
const R1 = 'a'.repeat(32), R2 = 'b'.repeat(32);
const open = (url) => new Promise((resolve, reject) => { const ws = new WebSocket(url); ws.binaryType = 'arraybuffer'; ws.onopen = () => resolve(ws); ws.onerror = () => reject(new Error('open failed ' + url)); ws.onclose = (e) => reject(new Error('closed ' + e.code)); });
const next = (ws, ms = 3000) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('timeout')), ms); ws.addEventListener('message', (e) => { clearTimeout(t); resolve(e.data); }, { once: true }); });
const silent = (ws, ms = 600) => new Promise((resolve) => { const t = setTimeout(() => resolve(true), ms); ws.addEventListener('message', () => { clearTimeout(t); resolve(false); }, { once: true }); });
const results = [];
const check = (name, ok) => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

const a = await open(room(R1)), b = await open(room(R1)), c = await open(room(R2));
// binary frames reach the other socket in the room, byte for byte, and nobody else
const payload = new Uint8Array(5000).map((_, i) => i % 251);
const got = next(b); const leak = silent(c); const echo = silent(a);
a.send(payload);
const data = new Uint8Array(await got);
check('binary frame forwarded verbatim to the peer', data.length === payload.length && data.every((v, i) => v === payload[i]));
check('not delivered to another room', await leak);
check('not echoed to the sender', await echo);
// keep-alive
const pong = next(a); const quiet = silent(b);
a.send('ping');
check('"ping" answered with "pong"', (await pong) === 'pong');
check('"ping" is not forwarded', await quiet);
// invalid paths are refused
const refused = async (url) => { try { const ws = await open(url); ws.close(); return false; } catch { return true; } };
check('malformed room id refused', await refused(`${base}/v1/room/not-a-room`));
check('unknown path refused', await refused(`${base}/elsewhere`));
// room is capped
const extra = []; let capped = false;
for (let i = 0; i < 8; i++) { try { extra.push(await open(room(R1))); } catch { capped = true; break; } }
check('room size is capped', capped && extra.length <= 4);
for (const ws of [a, b, c, ...extra]) ws.close();
const health = await fetch(base.replace(/^ws/, 'http') + '/health').then((r) => r.text());
check('/health answers ok', health.trim() === 'ok');
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
