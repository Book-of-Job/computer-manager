// Reads and changes computer-manager-data on GitHub from the page. manager/computers.py says what the repo holds.
export const ONLINE = 180;   // seconds since the last report
const NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const PRIVATE = ['winkyfaceemoji/claude_files', 'winkyfaceemoji/claude-usage-data'];   // what the key must not open: claude_files runs on every computer

// The same rules as clean() in computers.py: anything missing or odd means on, 80%, no lower while in use.
export function clean(s) {
  const o = s && typeof s === 'object' ? s : {};
  const number = (v, other) => (Number.isInteger(v) ? Math.min(100, Math.max(10, v)) : other);
  return { on: o.on !== false, level: number(o.level, 80), here: number(o.here, 100) };
}

const number = (v) => (typeof v === 'number' ? v : null);

export class Trouble extends Error { constructor(kind, text, status) { super(text); this.kind = kind; this.status = status; } }
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (text) => Uint8Array.from(atob(text.replace(/\s/g, '')), (c) => c.charCodeAt(0));

export function store({ key, repo = 'winkyfaceemoji/computer-manager-data', api = 'https://api.github.com', fetch = globalThis.fetch.bind(globalThis) }) {
  async function call(path, options = {}) {
    let r;
    try {
      r = await fetch(`${api}/repos/${repo}/${path}`, { cache: 'no-store', ...options,
        headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + key, ...options.headers } });
    } catch { throw new Trouble('network', 'Couldn’t reach GitHub. Check this device’s internet connection.'); }
    if (r.ok) return r;
    if (r.status === 401) throw new Trouble('key', 'GitHub didn’t accept this key. It may have expired or been deleted.');
    if (r.status === 409 || r.status === 422) throw new Trouble('race', 'Something else saved at the same time.');
    if (r.status === 429 || r.headers.get('x-ratelimit-remaining') === '0') throw new Trouble('limit', 'GitHub is limiting this key for now. Try again in a few minutes.');
    if (r.status === 403 || r.status === 404) throw new Trouble('key', 'This key can’t open computer-manager-data. It needs access to that repository, with Contents set to read and write.', r.status);
    throw new Trouble('github', `GitHub had a problem (${r.status}). Try again in a minute.`);
  }
  // Refuses a key that opens more than it should. Anything but a clear "not found" counts as unsafe.
  async function narrow() {
    for (const other of PRIVATE) {
      let r;
      try { r = await fetch(`${api}/repos/${other}`, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + key } }); }
      catch { throw new Trouble('network', 'Couldn’t reach GitHub. Check this device’s internet connection.'); }
      if (r.ok) throw new Trouble('wide', 'This key opens more than computer-manager-data, so it wasn’t kept. Delete it on GitHub and create one for only that repository.');
      if (r.status === 401) throw new Trouble('key', 'GitHub didn’t accept this key. It may have expired or been deleted.');
      if (r.status !== 404) throw new Trouble('github', `Couldn’t check what this key opens (${r.status}), so it wasn’t kept. Try again in a few minutes.`);
    }
  }
  const raw = async (file, ref) => JSON.parse(await (await call(`contents/${file}?ref=${encodeURIComponent(ref)}`, { headers: { Accept: 'application/vnd.github.raw+json' } })).text());

  // Every computer, by name: its settings, its last report, and whether it's online.
  async function load(now = Date.now()) {
    const [settings, refs] = await Promise.all([raw('settings.json', 'main'), call('git/matching-refs/heads/status/').then((r) => r.json())]);
    const said = {};
    await Promise.all(refs.map(async ({ ref }) => { const n = ref.slice('refs/heads/status/'.length); const s = await raw('status.json', 'status/' + n).catch((e) => { if (e.kind) throw e; }); if (s && !Number.isNaN(Date.parse(s.at))) said[n] = s; }));
    const wanted = settings?.computers || {};
    return [...new Set([...Object.keys(wanted), ...Object.keys(said)])].filter((n) => NAME.test(n)).sort().map((name) => {
      const s = said[name], ago = s ? (now - Date.parse(s.at)) / 1000 : null;
      const want = clean(wanted[name]);
      return { name, ...want, ago, seen: s ? Date.parse(s.at) : null, online: ago !== null && Math.abs(ago) <= ONLINE, cpu: number(s?.cpu), free: number(s?.free), memory: number(s?.memory),
        running: Array.isArray(s?.running) ? s.running.map(String) : [], claude: s?.claude ?? null, using: s?.using === true, sees: s?.sees !== false, applied: !!s && s.on === want.on && s.level === want.level && s.here === want.here };
    });
  }

  // Change one computer. If something else saved in between, start again from what it saved.
  async function save(name, change) {
    for (let tries = 0; ; tries++) {
      const file = await (await call('contents/settings.json?ref=main')).json();
      const all = JSON.parse(new TextDecoder().decode(unb64(file.content)));
      all.computers ??= {}; all.computers[name] = { ...all.computers[name], ...change };
      try {
        await call('contents/settings.json', { method: 'PUT', body: JSON.stringify({ message: `${name}: ` + Object.entries(change).map(([k, v]) => `${k} ${v}`).join(', '), content: b64(new TextEncoder().encode(JSON.stringify(all, null, 2) + '\n')), sha: file.sha, branch: 'main' }) });
        return clean(all.computers[name]);
      } catch (e) { if (e.kind !== 'race' || tries >= 4) throw e; }
    }
  }
  // Any other file, as bytes; null when it isn't there.
  async function read(file, ref) {
    try { return new Uint8Array(await (await call(`contents/${file}?ref=${encodeURIComponent(ref)}`, { headers: { Accept: 'application/vnd.github.raw+json' } })).arrayBuffer()); }
    catch (e) { if (e.status === 404) return null; throw e; }
  }
  // Replace a file on main with what make(its bytes or null) returns, starting again if something else saved in between.
  async function write(file, message, make) {
    for (let tries = 0; ; tries++) {
      let old = null;
      try { old = await (await call(`contents/${file}?ref=main`)).json(); } catch (e) { if (e.status !== 404) throw e; }
      const bytes = await make(old && unb64(old.content));
      try { await call('contents/' + file, { method: 'PUT', body: JSON.stringify({ message, content: b64(bytes), branch: 'main', ...(old && { sha: old.sha }) }) }); return; }
      catch (e) { if (e.kind !== 'race' || tries >= 4) throw e; }
    }
  }
  const computers = async () => (await (await call('git/matching-refs/heads/status/')).json()).map((r) => r.ref.slice('refs/heads/status/'.length)).filter((n) => NAME.test(n));
  return { load, save, narrow, read, write, computers };
}
