// Gives Skill health's page, which was written for Claude, the same things here: its data, its database and its two buttons.
// Everything goes through computer-manager-data, sealed (sealed.js). skill-health/pipeline/share.py is the other end.
import { store, Trouble } from '../store.js';
import { seal, unseal, device } from './sealed.js';

const EVERY = 20000, realFetch = window.fetch.bind(window);
const text = (b) => new TextDecoder().decode(b), json = (v) => new TextEncoder().encode(JSON.stringify(v));
let github, me, version, secret, files, saved = {}, ready;
const opened = new Promise((ok) => { ready = ok; });

// ---------- letting this device in ----------
const door = document.getElementById('door'), says = (t) => { door.querySelector('.says').textContent = t; };
function show(title, body, code) {
  door.hidden = false; door.querySelector('h2').textContent = title; door.querySelector('.why').textContent = body;
  door.querySelector('.code').hidden = !code; if (code) door.querySelector('.code code').textContent = code;
}
door.querySelector('button').addEventListener('click', async (e) => {
  const b = e.target, line = 'Let this device into Skill health: ' + door.querySelector('code').textContent;
  try { await navigator.clipboard.writeText(line); b.textContent = 'Copied'; } catch { b.textContent = 'Couldn’t copy. Select the code instead'; }
  setTimeout(() => { b.textContent = 'Copy the message'; }, 2000);
});
async function enter() {
  let key; try { key = localStorage.getItem('computer-manager-key'); } catch { /* blocked */ }
  if (!key) return show('Connect this device first', 'Skill health uses the same GitHub key as your computers. Open Computers, paste the key there, then come back.');
  if (!github) { const g = store({ key }); await g.narrow(); github = g; }
  me = await device(); const code = (me.code + me.proof).match(/.{4}/g).join('-');
  const keys = await github.read('keys.json', 'skill-health'), mine = keys && JSON.parse(text(keys))[me.code];
  if (!mine) {
    if (!await github.read(`devices/${me.code}.json`, 'main')) await github.write(`devices/${me.code}.json`, 'A device asks to open Skill health', () => json({ pub: me.pub }));
    show('Let this device in', 'Your messages are locked, and each device needs your OK once. Send this to Claude in your Computer manager project. This page opens by itself afterwards.', code);
    return setTimeout(start, EVERY);
  }
  secret = await me.unwrap(mine); version = mine.version;
  const seen = await me.seen();
  if (version < seen.version) throw new Error(OLD);
  if (version > seen.version) await me.see(version, 0);
  const data = await github.read('data.sealed', 'skill-health');
  if (!data) { show('No data yet', 'This device is in. The data arrives with the next refresh, and this page opens by itself.'); return setTimeout(start, EVERY); }
  files = await unseal(secret, 'data', data); await readSaved();
  door.hidden = true; ready();
}
const why = (e) => (e instanceof Trouble ? e.message : 'This page couldn’t open its data: ' + e.message + '.');
function start() { says(''); enter().catch((e) => { if (door.hidden) show('Skill health didn’t open', 'It tries again by itself.'); says(why(e)); setTimeout(start, EVERY); }); }

// ---------- what you save ----------
const KINDS = ['labels', 'mistakes', 'prompts', 'builds'], OLD = 'an older copy was put back in computer-manager-data. If this stays, ask Claude to look';
async function whole(b) {
  const v = b && await unseal(secret, 'saved', b), n = v?.n || 0;
  if (n < (await me.seen()).n) throw new Error(OLD);
  await me.see(version, n);
  return { n, ...Object.fromEntries(KINDS.map((k) => [k, v?.[k] || {}])) };
}
async function readSaved() { saved = await whole(await github.read('saved.sealed', 'main')); }
async function keep(kind, id, record) {
  let next;
  await github.write('saved.sealed', 'Saved on the page', async (old) => { next = await whole(old); next.n++; next[kind][id] = record; return seal(secret, 'saved', next); });
  saved = next; await me.see(version, next.n);
}
let line = Promise.resolve();   // one save at a time, so quick clicks don't race each other
const save = (...a) => { const mine = line.then(() => keep(...a)); line = mine.catch(() => {}); return mine; };

// The newest news of each build: what you asked for, then what your computers say about it.
const later = (a, b) => (a.asked !== b.asked ? a.asked > b.asked : (a.ended || a.started || (a.state === 'asked' ? '' : ' ')) > (b.ended || b.started || (b.state === 'asked' ? '' : ' ')));
async function builds() {
  const all = { ...saved.builds };
  await Promise.all((await github.computers()).map(async (n) => {
    try { const b = await github.read('builds.sealed', 'status/' + n); if (b) for (const r of Object.values(await unseal(secret, 'builds', b))) if (!all[r.id] || later(r, all[r.id])) all[r.id] = r; }
    catch (e) { if (e instanceof Trouble) throw e; /* not sealed by your computers: ignore it */ }
  }));
  return all;
}

// ---------- what the page expects from Claude ----------
const docs = (all) => ({ docs: Object.entries(all).map(([id, v]) => ({ id, data: () => v })) });
const collection = (kind) => ({
  limit: () => ({ get: async () => { await opened; return docs(saved[kind]); } }),
  doc: (id) => ({ set: async (v) => { if (kind !== 'builds') await save(kind, id, v); } }),   // a build is saved by its button, below
  onSnapshot: (tell) => {
    const look = async () => { try { if (!document.hidden) { await readSaved(); tell(docs(await builds())); } } catch { /* the next look may work */ } setTimeout(look, EVERY); };
    look();
  },
});
const refreshed = { get: async () => { const b = await github.read('refresh.json', 'main'), v = b && JSON.parse(text(b)); return { exists: !!v, data: () => v }; }, set: async () => {} };   // saved by its button too
async function callTool(_, __, { trigger_id: button, text: said = '' }) {
  try {
    if (button === 'refresh') return await github.write('refresh.json', 'Refresh Skill health', () => json({ started: Date.now() }));
    const [, mistake, project, , only] = said.match(/^Mistake: (.+)\nProject: (.+?)(\nComputer: (.+))?$/), id = mistake + '~' + project;
    await save('builds', id, { id, mistake, project, ...(only && { only }), state: 'asked', asked: new Date().toISOString() });
  } catch (e) { throw Object.assign(new Error(e.message), { code: e.message.replace(/\.$/, '') }); }
}
const tools = { db: { collection, doc: () => refreshed }, mcp: { callTool },
  downloads: { save: async ({ filename, data }) => { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); } } };
window.claude = { use: async (name) => { await opened; return tools[name]; } };
window.fetch = async (path, ...more) => {
  if (typeof path !== 'string' || !/^(data|fixes)\//.test(path)) return realFetch(path, ...more);
  await opened;
  return path in files ? new Response(files[path]) : new Response('', { status: 404 });
};
start();
