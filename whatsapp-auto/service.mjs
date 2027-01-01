// Service d'envoi automatique WhatsApp - Cabinet Salima Smile
// Relie le telephone du cabinet par QR code (appareil connecte) et envoie les messages
// demandes par l'application (rappels, paiements, suivi des seances).
// ATTENTION : connexion non officielle (bibliotheque Baileys). Volume volontairement limite.
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.WA_PORT || process.argv[2] || 8081);
const SESSION = path.join(DIR, 'session');        // cles de l'appareil connecte
const LOGFILE = path.join(DIR, 'envois.json');    // historique (evite les doublons)
const DRY = process.env.WA_DRY === '1';           // mode test : rien n'est vraiment envoye
const MAX_PER_DAY = 150;                          // garde-fou anti-blocage
const PAUSE_MIN = DRY ? 1500 : 6000, PAUSE_MAX = DRY ? 2500 : 14000;  // pause entre deux messages (ms)
let lastSentAt = 0;

let sock = null, state = 'starting', qrDataUrl = null, me = null, lastError = '', reconnectTimer = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const log = (...a) => console.log(new Date().toLocaleTimeString('fr-FR'), ...a);

// ---------- historique des envois ----------
let hist = { sent: {}, failed: {}, recent: [], day: today(), count: 0 };
try { hist = { ...hist, ...JSON.parse(fs.readFileSync(LOGFILE, 'utf8')) }; } catch {}
hist.failed = hist.failed || {};
function saveHist() {
  const keys = Object.keys(hist.sent);
  if (keys.length > 5000) for (const k of keys.slice(0, keys.length - 5000)) delete hist.sent[k];
  const fk = Object.keys(hist.failed);
  if (fk.length > 500) for (const k of fk.slice(0, fk.length - 500)) delete hist.failed[k];
  hist.recent = hist.recent.slice(0, 60);
  fs.writeFileSync(LOGFILE + '.tmp', JSON.stringify(hist));
  fs.renameSync(LOGFILE + '.tmp', LOGFILE);
}
function countToday() { if (hist.day !== today()) { hist.day = today(); hist.count = 0; } return hist.count; }
const mask = n => String(n).replace(/^(\d{3})\d+(\d{2})$/, '$1•••••$2');

// ---------- planning : messages programmes (rappels la veille, suivi du soir) ----------
// L'application envoie la liste complete des messages a venir ; le service les envoie
// lui-meme a l'heure prevue, MEME SI l'application est fermee.
const PLANFILE = path.join(DIR, 'planning.json');
const WIN_START = 8 * 60, WIN_END = 21 * 60;      // envois programmes seulement entre 8h et 21h
let plan = { items: [], updated: null };
try { plan = { ...plan, ...JSON.parse(fs.readFileSync(PLANFILE, 'utf8')) }; } catch {}
function savePlan() {
  fs.writeFileSync(PLANFILE + '.tmp', JSON.stringify(plan));
  fs.renameSync(PLANFILE + '.tmp', PLANFILE);
}
const inWindow = (d = new Date()) => { const m = d.getHours() * 60 + d.getMinutes(); return m >= WIN_START && m < WIN_END; };
function planInfo() {
  const since = Date.now() - 20 * 864e5, done = {}, failed = {};
  for (const [k, v] of Object.entries(hist.sent)) if (/^(rappel|suivi):/.test(k) && Date.parse(v.at) > since) done[k] = v.at;
  for (const [k, v] of Object.entries(hist.failed)) if (/^(rappel|suivi):/.test(k) && Date.parse(v.at) > since) failed[k] = v.error;
  return { done, failed, planned: planPending().map(i => ({ ref: i.ref, at: i.at })).sort((a, b) => a.at.localeCompare(b.at)), planUpdated: plan.updated };
}
const planPending = () => { const now = Date.now(); return plan.items.filter(i => !hist.sent[i.ref] && !hist.failed[i.ref] && Date.parse(i.until) > now); };
function planTick() {
  if (state !== 'connected' || !inWindow()) return;
  const now = Date.now();
  for (const it of planPending()) {
    if (Date.parse(it.at) > now || queue.some(j => j.ref === it.ref)) continue;
    log('Envoi programme : ' + it.ref.split(':')[0] + ' -> ' + mask(it.phone));
    enqueue({ phone: it.phone, text: it.text, ref: it.ref, until: it.until });
  }
}
setInterval(planTick, 30000);

// ---------- connexion WhatsApp ----------
async function connect() {
  clearTimeout(reconnectTimer);
  if (DRY) {
    state = 'qr';
    qrDataUrl = await QRCode.toDataURL('MODE-TEST-SALIMA-SMILE', { margin: 1, width: 300 });
    log('[TEST] QR code factice affiche. POST /test/connect pour simuler le scan.');
    return;
  }
  const { state: auth, saveCreds } = await useMultiFileAuthState(SESSION);
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch {}
  sock = makeWASocket({
    auth, version,
    logger: pino({ level: 'silent' }),
    browser: Browsers.windows('Salima Smile'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async u => {
    if (u.qr) {
      state = 'qr';
      qrDataUrl = await QRCode.toDataURL(u.qr, { margin: 1, width: 300 });
      log('QR code pret : scannez-le depuis l\'application (menu WhatsApp > Connexion).');
    }
    if (u.connection === 'open') {
      state = 'connected'; qrDataUrl = null; lastError = '';
      me = { id: (sock.user?.id || '').split(':')[0].split('@')[0], name: sock.user?.name || '' };
      log('WhatsApp CONNECTE : +' + me.id + (me.name ? ' (' + me.name + ')' : ''));
      pump(); setTimeout(planTick, 3000);
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      me = null;
      if (code === DisconnectReason.loggedOut) {
        log('Telephone deconnecte (appareil retire). Nouveau QR code...');
        state = 'logged_out';
        fs.rmSync(SESSION, { recursive: true, force: true });
        reconnectTimer = setTimeout(connect, 1500);
      } else if (code === DisconnectReason.connectionReplaced) {
        state = 'replaced'; lastError = 'Une autre session a pris le relais (service lance deux fois ?)';
        log(lastError);
      } else {
        if (state === 'connected') state = 'reconnecting';
        log('Connexion interrompue (code ' + code + '), nouvelle tentative...');
        reconnectTimer = setTimeout(connect, code === DisconnectReason.restartRequired ? 500 : 4000);
      }
    }
  });
}

// ---------- file d'envoi (un message a la fois, avec pauses) ----------
const queue = [];
let busy = false;
function enqueue(job) {
  const same = queue.find(j => j.ref && j.ref === job.ref);
  if (same) return same.promise;
  job.promise = new Promise((res) => { job.resolve = res; });
  queue.push(job);
  pump();
  return job.promise;
}
async function pump() {
  if (busy || state !== 'connected') return;
  busy = true;
  try {
    while (queue.length && state === 'connected') {
      const head = queue[0];
      if (head.ref && hist.sent[head.ref]) { queue.shift(); head.resolve({ ok: true, duplicate: true, at: hist.sent[head.ref].at }); continue; }
      if (head.until && Date.parse(head.until) <= Date.now()) { queue.shift(); head.resolve({ ok: false, error: 'Trop tard : heure du rendez-vous depassee' }); continue; }
      const wait = lastSentAt + rand(PAUSE_MIN, PAUSE_MAX) - Date.now();
      if (wait > 0) await sleep(wait);   // jamais deux messages trop rapproches
      if (state !== 'connected') break;
      const job = queue.shift();
      let result;
      try {
        if (countToday() >= MAX_PER_DAY) throw new Error('Limite de ' + MAX_PER_DAY + ' messages par jour atteinte (protection du numero).');
        lastSentAt = Date.now();
        await sendOne(job);
        hist.count++;
        if (job.ref) { hist.sent[job.ref] = { at: new Date().toISOString(), phone: job.phone }; delete hist.failed[job.ref]; }
        result = { ok: true, at: new Date().toISOString() };
        log('Envoye a ' + mask(job.phone) + (job.ref ? ' [' + job.ref.split(':')[0] + ']' : ''));
      } catch (e) {
        result = { ok: false, error: e.message || String(e) };
        if (e.permanent && job.ref) { hist.failed[job.ref] = { at: new Date().toISOString(), error: result.error }; delete hist.sent[job.ref]; }
        log('ECHEC ' + mask(job.phone) + ' : ' + result.error);
      }
      hist.recent.unshift({ at: new Date().toISOString(), phone: mask(job.phone), type: (job.ref || 'manuel').split(':')[0], ok: result.ok, error: result.error || '' });
      saveHist();
      job.resolve(result);
    }
  } finally { busy = false; }
}
async function sendOne({ phone, text }) {
  if (DRY) { await sleep(300); log('[TEST] message non envoye :\n' + text); return; }
  const found = await sock.onWhatsApp(phone);
  const hit = found && found[0];
  if (!hit || !hit.exists) throw Object.assign(new Error('Ce numero n\'a pas de compte WhatsApp'), { permanent: true });
  await sock.presenceSubscribe(hit.jid).catch(() => {});
  await sock.sendPresenceUpdate('composing', hit.jid).catch(() => {});
  await sleep(rand(1200, 2600));
  await sock.sendPresenceUpdate('paused', hit.jid).catch(() => {});
  await sock.sendMessage(hit.jid, { text });
}

// ---------- API HTTP pour l'application ----------
function reply(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 3000000) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
    });
    return res.end();
  }
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/status') {
      return reply(res, 200, { state, qr: state === 'qr' ? qrDataUrl : null, me, error: lastError, queue: queue.length,
        today: countToday(), max: MAX_PER_DAY, recent: hist.recent.slice(0, 20), test: DRY, ...planInfo() });
    }
    if (req.method === 'POST' && url.pathname === '/send') {
      const b = await readBody(req);
      const phone = String(b.phone || '').replace(/\D/g, '');
      const text = String(b.text || '').trim();
      const ref = b.ref ? String(b.ref).slice(0, 200) : '';
      if (!phone || phone.length < 9 || !text) return reply(res, 400, { ok: false, error: 'Numero ou message manquant' });
      if (ref && hist.sent[ref]) return reply(res, 200, { ok: true, duplicate: true, at: hist.sent[ref].at });
      if (state !== 'connected') return reply(res, 503, { ok: false, error: 'WhatsApp n\'est pas connecte (scannez le QR code).' });
      return reply(res, 200, await enqueue({ phone, text, ref }));
    }
    if (req.method === 'POST' && url.pathname === '/logout') {
      log('Deconnexion demandee depuis l\'application.');
      if (!DRY && sock) { try { await sock.logout(); } catch {} }
      fs.rmSync(SESSION, { recursive: true, force: true });
      state = 'starting'; me = null; qrDataUrl = null;
      setTimeout(connect, 1500);
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/schedule') {
      const b = await readBody(req);
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 1000).map(i => ({
        ref: String(i.ref || '').slice(0, 200), type: String(i.type || '').slice(0, 20),
        phone: String(i.phone || '').replace(/\D/g, ''), text: String(i.text || '').trim().slice(0, 4000),
        at: new Date(i.at).toISOString(), until: new Date(i.until).toISOString(),
      })).filter(i => /^(rappel|suivi):/.test(i.ref) && i.phone.length >= 9 && i.text);
      plan = { items, updated: new Date().toISOString() };
      savePlan();
      log('Planning mis a jour : ' + planPending().length + ' message(s) programme(s).');
      setTimeout(planTick, 500);
      return reply(res, 200, { ok: true, count: items.length });
    }
    if (DRY && req.method === 'POST' && url.pathname === '/test/connect') {
      state = 'connected'; qrDataUrl = null; me = { id: '213555000000', name: 'Mode test' }; pump(); setTimeout(planTick, 500);
      return reply(res, 200, { ok: true });
    }
    reply(res, 404, { ok: false, error: 'introuvable' });
  } catch (e) {
    reply(res, 500, { ok: false, error: e.message || String(e) });
  }
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error('\nLe port ' + PORT + ' est deja utilise : le service WhatsApp tourne peut-etre deja.\n');
  else console.error(e);
  process.exit(1);
});
// En ligne (Oracle) : WA_HOST=127.0.0.1 => seul le serveur de l'application peut l'appeler.
server.listen(PORT, process.env.WA_HOST || '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log('=============================================================');
  console.log('  SALIMA SMILE - Service WhatsApp automatique' + (DRY ? ' (MODE TEST)' : ''));
  console.log('=============================================================');
  console.log('  Port ' + PORT + '  (' + ['localhost', ...ips].join(', ') + ')');
  console.log('  Ouvrez l\'application > WhatsApp > Connexion pour scanner le QR code.');
  console.log('  Laissez cette fenetre OUVERTE.\n');
  connect().catch(e => { lastError = e.message; log('Erreur : ' + e.message); reconnectTimer = setTimeout(connect, 5000); });
});
process.on('unhandledRejection', e => log('Erreur : ' + (e && e.message || e)));
