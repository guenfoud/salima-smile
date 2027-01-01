// Serveur en ligne du cabinet Salima Smile (Oracle Cloud ou tout serveur Linux).
// - Connexion verifiee PAR LE SERVEUR (aucune donnee n'est envoyee avant la connexion).
// - Sessions par cookie HttpOnly, limitation des essais de mot de passe.
// - Meme API de synchronisation que serveur.ps1 (/api/version, /api/db, 409 + fusion).
// - Relais securise vers le service WhatsApp local (/wa/... -> 127.0.0.1:8081).
// Ecoute sur 127.0.0.1 : le HTTPS est assure par Caddy devant.
// Node 20+ ; aucune dependance.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.APP_DIR || path.resolve(HERE, '..');           // dossier contenant index.html
const DATA = process.env.DATA_DIR || path.join(ROOT, 'donnees');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const WA_URL = process.env.WA_URL || 'http://127.0.0.1:8081';
const SESSION_H = Number(process.env.SESSION_HOURS || 12);
const BAK = path.join(DATA, 'sauvegardes');
const DB_FILE = path.join(DATA, 'cabinet.json');
const VER_FILE = path.join(DATA, 'version.txt');
const SES_FILE = path.join(DATA, 'sessions.json');
const CODE_FILE = path.join(DATA, 'CODE-INSTALLATION.txt');
fs.mkdirSync(BAK, { recursive: true, mode: 0o700 });

/* ---------- donnees ---------- */
let version = fs.existsSync(VER_FILE) ? Number(fs.readFileSync(VER_FILE, 'utf8').trim()) || 0 : 0;
let db = null;
try { if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { console.error('cabinet.json illisible :', e.message); process.exit(1); }

function writeDb(next) {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
  db = next; version++;
  fs.writeFileSync(VER_FILE, String(version));
  const day = new Date().toISOString().slice(0, 10);
  fs.copyFileSync(DB_FILE, path.join(BAK, `cabinet-${day}.json`));
  // garder 60 sauvegardes journalieres
  const old = fs.readdirSync(BAK).filter(f => /^cabinet-\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - 60))) fs.rmSync(path.join(BAK, f), { force: true });
}
const auth = () => db?.settings?.auth || null;
const configured = () => !!(auth()?.salt && auth()?.docteur && auth()?.reception);
const hashPw = (salt, pw) => crypto.createHash('sha256').update(salt + '|' + pw, 'utf8').digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Les empreintes des mots de passe ne quittent jamais le serveur.
function publicDb(d) {
  if (!d) return null;
  const c = structuredClone(d);
  if (c.settings?.auth) c.settings.auth = { salt: c.settings.auth.salt, configured: true };
  return c;
}

/* ---------- code d'installation (premiere utilisation sans donnees) ---------- */
let setupCode = null;
if (!configured()) {
  setupCode = fs.existsSync(CODE_FILE) ? fs.readFileSync(CODE_FILE, 'utf8').trim() : crypto.randomBytes(5).toString('hex').toUpperCase();
  fs.writeFileSync(CODE_FILE, setupCode, { mode: 0o600 });
}

/* ---------- sessions ---------- */
let sessions = {};
try { sessions = JSON.parse(fs.readFileSync(SES_FILE, 'utf8')); } catch {}
const saveSessions = () => { try { fs.writeFileSync(SES_FILE, JSON.stringify(sessions), { mode: 0o600 }); } catch {} };
function newSession(role) {
  const t = crypto.randomBytes(32).toString('hex');
  sessions[crypto.createHash('sha256').update(t).digest('hex')] = { role, exp: Date.now() + SESSION_H * 3600e3 };
  saveSessions(); return t;
}
function getSession(req) {
  const m = /(?:^|;\s*)ss_sess=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const k = crypto.createHash('sha256').update(m[1]).digest('hex'), s = sessions[k];
  if (!s || s.exp < Date.now()) { if (s) { delete sessions[k]; saveSessions(); } return null; }
  return { ...s, key: k };
}
setInterval(() => { const n = Date.now(); let ch = false; for (const k in sessions) if (sessions[k].exp < n) { delete sessions[k]; ch = true; } if (ch) saveSessions(); }, 3600e3).unref();

/* ---------- limitation des essais ---------- */
const fails = new Map(); // ip -> {n, until, first}
function clientIp(req) {
  const peer = req.socket.remoteAddress || '';
  const fwd = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1') && fwd ? fwd : peer;
}
function blocked(ip) { const f = fails.get(ip); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0; }
function fail(ip) {
  const n = Date.now(), f = fails.get(ip) || { n: 0, first: n, until: 0 };
  if (n - f.first > 15 * 60e3) { f.n = 0; f.first = n; }
  f.n++; if (f.n >= 8) { f.until = n + 15 * 60e3; f.n = 0; f.first = n; console.log(`[securite] ${ip} bloque 15 min (trop d'essais)`); }
  fails.set(ip, f);
}

/* ---------- reponses ---------- */
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
};
function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  const b = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, ...SEC, ...extra });
  res.end(b);
}
function readBody(req, max = 25 * 1024 * 1024) {
  return new Promise((ok, ko) => {
    const chunks = []; let len = 0;
    req.on('data', c => { len += c.length; if (len > max) { ko(new Error('trop gros')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', ko);
  });
}
const isHttps = req => req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1';
const cookie = (req, v, maxAge) => `ss_sess=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
// Les requetes qui modifient doivent venir de la page elle-meme (protection CSRF en plus de SameSite).
function sameOrigin(req) {
  const o = req.headers.origin; if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

/* ---------- application ---------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return send(res, 403, { error: 'origine refusee' });

    if (req.method === 'GET' && (p === '/' || p === '/index.html'))
      return send(res, 200, fs.readFileSync(path.join(ROOT, 'index.html')), 'text/html; charset=utf-8');
    // base publique des médicaments algériens (aucune donnée patient)
    if (req.method === 'GET' && p === '/medicaments-dz.js' && fs.existsSync(path.join(ROOT, 'medicaments-dz.js')))
      return send(res, 200, fs.readFileSync(path.join(ROOT, 'medicaments-dz.js')), 'text/javascript; charset=utf-8');

    // public : nom du cabinet (deja affiche sur l'ecran de connexion) + etat
    if (p === '/api/version') {
      const s = db?.settings || {};
      return send(res, 200, { version, cloud: true, configured: configured(), pub: { cabinet: s.cabinet, docteur: s.docteur, recepNom: s.recepNom } });
    }

    if (p === '/api/login' && req.method === 'POST') {
      const ip = clientIp(req), m = blocked(ip);
      if (m) return send(res, 429, { error: `Trop d'essais. Réessayez dans ${m} min.` });
      const { role, password } = JSON.parse(await readBody(req, 10000) || '{}');
      const a = auth();
      if (!configured()) return send(res, 409, { error: 'non configuré' });
      if (!['docteur', 'reception'].includes(role) || typeof password !== 'string' || !same(hashPw(a.salt, password), a[role])) {
        fail(ip); return send(res, 401, { error: 'Mot de passe incorrect.' });
      }
      fails.delete(ip);
      console.log(`[connexion] ${role} depuis ${ip}`);
      return send(res, 200, { role }, undefined, { 'Set-Cookie': cookie(req, newSession(role), SESSION_H * 3600) });
    }

    if (p === '/api/recover' && req.method === 'POST') {
      const ip = clientIp(req), m = blocked(ip);
      if (m) return send(res, 429, { error: `Trop d'essais. Réessayez dans ${m} min.` });
      const { code, password } = JSON.parse(await readBody(req, 10000) || '{}');
      const a = auth();
      if (!configured() || !a.secours || typeof code !== 'string' || !same(hashPw(a.salt, code.trim().toUpperCase()), a.secours)) { fail(ip); return send(res, 401, { error: 'Code de secours incorrect.' }); }
      if (typeof password !== 'string' || password.length < 8) return send(res, 400, { error: '8 caractères minimum.' });
      const next = structuredClone(db); next.settings.auth.docteur = hashPw(a.salt, password); writeDb(next);
      for (const k in sessions) if (sessions[k].role === 'docteur') delete sessions[k]; saveSessions();
      console.log(`[securite] mot de passe du Docteur reinitialise depuis ${ip}`);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/setup' && req.method === 'POST') {
      if (configured()) return send(res, 409, { error: 'déjà configuré' });
      const ip = clientIp(req), m = blocked(ip);
      if (m) return send(res, 429, { error: `Trop d'essais. Réessayez dans ${m} min.` });
      const { code, auth: na, recepNom } = JSON.parse(await readBody(req, 20000) || '{}');
      if (!setupCode || typeof code !== 'string' || !same(code.trim().toUpperCase(), setupCode)) { fail(ip); return send(res, 401, { error: "Code d'installation incorrect." }); }
      if (!na || !/^[A-Z0-9]{6,}$/.test(na.salt || '') || ![na.docteur, na.reception, na.secours].every(h => /^[a-f0-9]{64}$/.test(h || ''))) return send(res, 400, { error: 'données invalides' });
      const next = db ? structuredClone(db) : { settings: {} };
      next.settings = { ...(next.settings || {}), auth: { salt: na.salt, docteur: na.docteur, reception: na.reception, secours: na.secours } };
      if (typeof recepNom === 'string' && recepNom.trim()) next.settings.recepNom = recepNom.trim().slice(0, 60);
      writeDb(next); setupCode = null; fs.rmSync(CODE_FILE, { force: true });
      console.log('[installation] comptes crees');
      return send(res, 200, { ok: true });
    }

    // ----- tout le reste exige une session -----
    const ses = getSession(req);
    if (p.startsWith('/api/') || p.startsWith('/wa/')) {
      if (!ses) return send(res, 401, { error: 'non connecté' });
    } else return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');

    if (p === '/api/session') return send(res, 200, { role: ses.role });
    if (p === '/api/logout' && req.method === 'POST') { delete sessions[ses.key]; saveSessions(); return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookie(req, '', 0) }); }

    if (p === '/api/db') {
      if (req.method === 'GET') return send(res, 200, { version, db: publicDb(db) });
      if (req.method === 'PUT') {
        const base = Number(url.searchParams.get('base'));
        if (base !== version) return send(res, 409, { version, db: publicDb(db) });
        let next; try { next = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'invalide' }); }
        if (!next || typeof next !== 'object' || !next.settings || !Array.isArray(next.patients)) return send(res, 400, { error: 'invalide' });
        // Comptes et droits : seuls les changements faits par le Docteur sont acceptes ;
        // les empreintes absentes (jamais envoyees au navigateur) sont conservees.
        const cur = auth() || {}, inc = next.settings.auth || {};
        const merged = { ...cur };
        if (ses.role === 'docteur') {
          for (const k of ['docteur', 'reception', 'secours']) if (/^[a-f0-9]{64}$/.test(inc[k] || '') && inc.salt === cur.salt) merged[k] = inc[k];
        } else if (db?.settings?.permsRecep) next.settings.permsRecep = db.settings.permsRecep;
        delete merged.configured;
        next.settings.auth = configured() ? merged : inc;
        writeDb(next);
        if (ses.role === 'docteur' && (merged.docteur !== cur.docteur || merged.reception !== cur.reception)) {
          for (const k in sessions) if (k !== ses.key && ((merged.docteur !== cur.docteur && sessions[k].role === 'docteur') || (merged.reception !== cur.reception && sessions[k].role === 'reception'))) delete sessions[k];
          saveSessions();
        }
        return send(res, 200, { version });
      }
      return send(res, 405, {});
    }

    // ----- relais WhatsApp (le service n'est jamais expose directement) -----
    if (p.startsWith('/wa/')) {
      const target = new URL(p.slice(3) + url.search, WA_URL);
      if (!/^\/(status|send|logout|schedule)$/.test(target.pathname)) return send(res, 404, { error: 'inconnu' });
      const body = req.method === 'POST' ? await readBody(req, 2 * 1024 * 1024) : undefined;
      try {
        const r = await fetch(target, { method: req.method, headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(30000) });
        return send(res, r.status, Buffer.from(await r.arrayBuffer()), r.headers.get('content-type') || 'application/json');
      } catch { return send(res, 502, { error: 'service WhatsApp arrêté' }); }
    }
    return send(res, 404, { error: 'inconnu' });
  } catch (e) {
    console.error('Erreur :', e.message);
    if (!res.headersSent) send(res, 500, { error: 'erreur serveur' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Salima Smile (en ligne) : http://${HOST}:${PORT}  — donnees : ${DATA}`);
  if (setupCode) console.log(`Premiere utilisation : code d'installation = ${setupCode}  (aussi dans ${CODE_FILE})`);
});
