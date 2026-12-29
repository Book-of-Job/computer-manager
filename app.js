import { store } from './store.js';

const $ = (id) => document.getElementById(id);
const KEY = 'computer-manager-key', EVERY = 20000;
const cards = new Map();   // name -> { el, c, saving, touching: '' | 'here' | 'level', failed }
// Why it takes no tasks from other computers (`ready` in manager/tasks.py), and what to do about it.
const TAKES = { 'signed out': 'Claude Code is signed out here, so other computers can’t send it tasks. Open Claude Code there and sign in.', 'no access': 'It can’t reach your GitHub projects, so other computers can’t send it tasks.' };
let github = null, loadedAt = 0, timer = 0;

const key = { get() { try { return localStorage.getItem(KEY); } catch { return null; } }, set(v) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* blocked: it lasts until the page closes */ } } };
const when = (ms) => {
  const d = new Date(ms), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + time;
};

// What a computer can do, in words. Speed is measured, so it only means something next to the others.
function size(c) {
  const best = [...cards.values()].map((x) => x.c).filter((x) => x?.speed).sort((a, b) => b.speed - a.speed)[0];
  const speed = !c.cores ? '' : !c.speed ? 'speed not measured yet' : best.name === c.name ? (cards.size > 1 ? 'the fastest' : '') : `${Math.max(1, Math.round((100 * c.speed) / best.speed))}% as fast as ${best.name}`;
  return [c.cores ? `${c.cores} cores` : '', speed, c.gpu ? c.gpu + (c.gpuGb >= 1 ? ` (${Math.round(c.gpuGb)} GB)` : '') : '', c.cores && c.disk !== null ? `${c.disk} GB disk free` : ''].filter(Boolean).join(' · ');
}

function draw(card) {
  const { el, c } = card, q = (s) => el.querySelector(s), now = c.using ? Math.min(c.level, c.here) : c.level, over = c.online && c.on && c.cpu > now;
  el.className = (c.online ? '' : 'away ') + (over ? 'over' : '');
  q('h2').textContent = c.name;
  q('.big').replaceChildren(...(c.online ? [String(c.cpu), Object.assign(document.createElement('small'), { textContent: '%' })] : ['–']));
  q('.state').textContent = !c.online ? 'offline' : over ? 'busy, over its limit' : c.using ? 'busy, you’re using it' : 'busy now';
  q('.mem').textContent = c.online ? `${c.free} of ${c.memory} GB free` : '';
  q('.onoff').textContent = c.on ? 'On' : 'Off';
  const s = q('.switch'); s.setAttribute('aria-checked', c.on); s.setAttribute('aria-label', `${c.name} may work`); s.disabled = card.saving;
  const r = q('.level'); r.disabled = card.saving; r.setAttribute('aria-label', `${c.name}: how busy it may get when you’re not using it, in percent`);
  if (card.touching !== 'level') r.value = c.level;
  const h = q('.here'); h.disabled = card.saving; h.setAttribute('aria-label', `${c.name}: how busy it may get while you use it, in percent`);
  if (card.touching !== 'here') h.value = Math.min(c.here, r.value);   // never above the other one
  q('.low').textContent = h.value + '%'; q('.high').textContent = r.value + '%';
  q('.gauge').style.setProperty('--cpu', (c.online ? c.cpu : 0) / 100);
  q('.run').textContent = c.online ? (c.running.length ? 'Claude is running ' + c.running.join(', ') : 'Claude isn’t running anything') : c.seen ? 'Last seen ' + when(c.seen) : 'Hasn’t reported in yet';
  q('.task').textContent = c.online && c.task ? `Working on “${c.task.title}” in ${c.task.project}` : '';
  q('.size').textContent = size(c);
  const note = q('.note'); note.classList.toggle('bad', !!card.failed);
  note.textContent = card.failed || (card.saving ? 'Saving…' : c.seen && !c.applied ? (c.online ? 'Saved. It follows within about a minute.' : 'Saved. It follows when it’s back online.')
    : c.online && c.claude === false ? 'Claude Code wasn’t found here, so it can’t take work.' : c.online && c.on && TAKES[c.takes] ? TAKES[c.takes] : over ? `New heavy work waits until it’s under ${now}%.` : c.online && !c.sees && c.here < c.level ? 'It can’t tell when you’re using it, so only the higher limit counts.' : '');
}

function cardFor(name) {
  if (cards.has(name)) return cards.get(name);
  const el = $('card').content.firstElementChild.cloneNode(true), card = { el, c: null, saving: false, touching: '', failed: '' };
  const r = el.querySelector('.level'), h = el.querySelector('.here');
  el.querySelector('.switch').addEventListener('click', () => change(card, { on: !card.c.on }));
  r.addEventListener('input', () => { card.touching = 'level'; if (r.value < 10) r.value = 10; draw(card); });
  r.addEventListener('change', () => { card.touching = ''; const level = Number(r.value); if (level !== card.c.level) change(card, { level }); else draw(card); });
  h.addEventListener('input', () => { card.touching = 'here'; h.value = Math.max(10, Math.min(h.value, card.c.level)); draw(card); });
  h.addEventListener('change', () => { card.touching = ''; const here = Number(h.value) >= card.c.level ? 100 : Number(h.value); if (here !== card.c.here) change(card, { here }); else draw(card); });
  cards.set(name, card); $('cards').append(el);
  return card;
}

async function change(card, what) {
  if (card.saving) return;
  const before = card.c;
  card.saving = true; card.failed = ''; card.c = { ...before, ...what, applied: false }; draw(card);
  try { await github.save(before.name, what); }
  catch (e) { card.c = before; card.failed = 'Not saved. ' + (e.kind ? e.message : 'Something went wrong. Try again.'); }
  card.saving = false; draw(card);
}

function header() {
  const all = [...cards.values()], online = all.filter((x) => x.c.online).length;
  $('count').textContent = all.length ? `${online} of ${all.length} computers online` : 'No computer has reported in yet';
  $('fresh').textContent = all.length ? `Checked at ${when(loadedAt)}` : 'Each computer shows up here a minute or so after it gets the update.';
}

async function refresh() {
  clearTimeout(timer);
  const mine = github;
  const busy = new Set([...cards].filter(([, x]) => x.saving).map(([n]) => n));   // a reading taken during a save could show the old setting
  try {
    const found = await mine.load();
    if (mine !== github) return true;
    loadedAt = Date.now(); $('trouble').textContent = '';
    for (const c of found) { const card = cardFor(c.name); if (busy.has(c.name) || card.saving) continue; card.c = c; }
    for (const x of cards.values()) if (x.c) draw(x);   // after all are in: speed compares them
    for (const [n, x] of cards) if (!found.some((c) => c.name === n)) { x.el.remove(); cards.delete(n); }
    header();
    return true;
  } catch (e) {
    if (mine !== github) return true;
    const text = e.kind ? e.message : 'GitHub’s answer couldn’t be read. Try again in a minute.';
    if (!loadedAt) return text;
    $('trouble').textContent = text + ` These are the readings from ${when(loadedAt)}.`;
    return true;
  } finally { if (mine === github && github && !document.hidden) timer = setTimeout(refresh, EVERY); }
}

async function connect(k) {
  github = store({ key: k }); loadedAt = 0;
  let ok;
  try { await github.narrow(); ok = await refresh(); } catch (e) { ok = e.message; if (e.kind === 'wide') key.set(''); }
  if (ok === true) { key.set(k); $('door').hidden = true; $('room').hidden = false; return ''; }
  clearTimeout(timer); github = null;
  return ok;
}
function door(text = '') { $('room').hidden = true; $('door').hidden = false; $('door-says').textContent = text; }

$('key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = e.target.querySelector('button'); b.disabled = true; b.textContent = 'Connecting…'; $('door-says').textContent = '';
  $('door-says').textContent = await connect($('key').value.trim());
  b.disabled = false; b.textContent = 'Connect'; if (!$('door-says').textContent) $('key').value = '';
});
$('forget').addEventListener('click', () => { key.set(''); github = null; clearTimeout(timer); cards.clear(); $('cards').replaceChildren(); door(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && github) refresh(); });

const saved = key.get();
if (saved) { $('room').hidden = false; connect(saved).then((text) => { if (text) { $('key').value = key.get() || ''; door(text); } }); } else door();
