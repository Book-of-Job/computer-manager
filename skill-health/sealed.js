// Opens and seals Skill health's files in the browser. skill-health/pipeline/share.py does the same on the computers.
const enc = new TextEncoder(), { subtle } = crypto;
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const hmac = (key) => subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const part = async (secret, what) => new Uint8Array(await subtle.sign('HMAC', await hmac(secret), enc.encode(what)));
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

async function aes(secret, salt, use) {   // the format `openssl enc -pbkdf2` writes
  const pass = await subtle.importKey('raw', enc.encode(hex(await part(secret, 'enc'))), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 10000 }, pass, 384));
  return [{ name: 'AES-CBC', iv: bits.slice(32) }, await subtle.importKey('raw', bits.slice(0, 32), 'AES-CBC', false, [use])];
}
const marked = (what, body) => join(enc.encode(what + '\0'), body);

export async function seal(secret, what, value) {
  const salt = crypto.getRandomValues(new Uint8Array(8)), [how, key] = await aes(secret, salt, 'encrypt');
  const body = join(enc.encode('Salted__'), salt, new Uint8Array(await subtle.encrypt(how, key, await through(enc.encode(JSON.stringify(value)), new CompressionStream('gzip')))));
  return join(body, new Uint8Array(await subtle.sign('HMAC', await hmac(await part(secret, 'mac')), marked(what, body))));
}
export async function unseal(secret, what, blob) {
  const body = blob.subarray(0, -32);
  if (!await subtle.verify('HMAC', await hmac(await part(secret, 'mac')), blob.subarray(-32), marked(what, body))) throw new Error(what + ' was changed by something other than this page');
  const [how, key] = await aes(secret, body.slice(8, 16), 'decrypt');
  return JSON.parse(new TextDecoder().decode(await through(new Uint8Array(await subtle.decrypt(how, key, body.subarray(16))), new DecompressionStream('gzip'))));
}

// This browser's own key pair, whose private half can't be copied out of the browser, and a value it made up (proof).
// The code the owner sends holds both. The proof is never on GitHub, so a secret marked with it can only have come from them.
const RSA = { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const ask = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export async function device() {
  const open = indexedDB.open('skill-health', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('keys');
  const db = await ask(open), get = () => ask(db.transaction('keys').objectStore('keys').get('device'));
  let pair = await get();
  if (!pair) {
    const made = await subtle.generateKey(RSA, false, ['encrypt', 'decrypt']);
    await ask(db.transaction('keys', 'readwrite').objectStore('keys').add(made, 'device')).catch(() => { /* another tab was first */ });
    pair = await get();
  }
  const put = (name, v) => ask(db.transaction('keys', 'readwrite').objectStore('keys').put(v, name)), look = (name) => ask(db.transaction('keys').objectStore('keys').get(name));
  if (!await look('proof')) await ask(db.transaction('keys', 'readwrite').objectStore('keys').add(hex(crypto.getRandomValues(new Uint8Array(10))), 'proof')).catch(() => { /* another tab was first */ });
  const proof = await look('proof'), pub = new Uint8Array(await subtle.exportKey('spki', pair.publicKey));
  const code = hex(await subtle.digest('SHA-256', pub)).slice(0, 20);
  return { pub: btoa(String.fromCharCode(...pub)), code, proof,
    // What this browser saw last: an older secret, or an older copy of what was saved, was put back by someone.
    seen: async () => await look('seen') || { version: 0, n: 0 }, see: (version, n) => put('seen', { version, n }),
    unwrap: async ({ version, key, mark }) => {
      const sent = Uint8Array.from(String(mark).match(/../g) || [], (h) => parseInt(h, 16));
      if (!await subtle.verify('HMAC', await hmac(enc.encode(proof)), sent, enc.encode(`${version} ${code} ${key}`))) throw new Error('the key sent to this device didn’t come from you');
      return new Uint8Array(await subtle.decrypt('RSA-OAEP', pair.privateKey, Uint8Array.from(atob(key), (c) => c.charCodeAt(0))));
    } };
}
