'use strict';
/**
 * [DSH-GH-ENCRYPT-v3] Jalankan vault enkripsi URL (ChaCha20) untuk worker GitHub.
 * Dipanggil workflow sebelum Build APK bila payload.encryptDomain true.
 * Mode 'native' di-fallback ke 'dart' di GitHub (tidak mem-patch Kotlin).
 *
 * v3: sama seperti worker/domainEncrypt.js (worker VPS):
 * - auto-scan juga jalan tanpa payload.url/domain (flow ZIP)
 * - URL ber-interpolasi, origin, dan hostname ikut dienkripsi
 * - literal string berdampingan diberi operator + (fix syntax error Dart)
 * - domain utama dipilih dari frekuensi/port/http, bukan URL pertama
 * - domain target dibersihkan dari network_security_config.xml
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const d = require('./domainEncrypt');

const project = process.argv[2] || 'work/project';
let payload = {};
try { payload = JSON.parse(process.env.PAYLOAD || '{}'); } catch (_) { payload = {}; }
const urlDiminta = String(payload.url || payload.domain || '').trim();
const modeDiminta = String(payload.encryptMode || process.env.FLUTTER_ENCRYPT_MODE || 'dart').toLowerCase();
const mode = modeDiminta === 'server' ? 'server' : 'dart';
const configUrl = String(payload.encryptConfigUrl || process.env.FLUTTER_ENCRYPT_CONFIG_URL || '').trim();
if (mode === 'server' && !configUrl) {
  console.log('[GH-ENCRYPT] Mode server butuh configUrl -> dilewati.');
  process.exit(0);
}
if (!fs.existsSync(path.join(project, 'lib'))) {
  console.log('[GH-ENCRYPT] Folder lib/ tidak ada -> dilewati.');
  process.exit(0);
}

function jalankan(skrip) {
  let keluaran = '';
  const con = { log: (...a) => { keluaran += a.join(' ') + '\n'; }, error: (...a) => { keluaran += a.join(' ') + '\n'; }, warn: (...a) => { keluaran += a.join(' ') + '\n'; } };
  new Function('require', 'process', 'console', skrip)(require, process, con);
  return keluaran;
}

function hitungDomain(u) {
  return String(u || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim();
}

/**
 * Pilih domain utama backend dari daftar token scan secara bertingkat:
 * 1) http + port non-standar (mis. bunda.queen-official.com:2026)
 * 2) port non-standar
 * 3) http non-pihak-ketiga
 * 4) non-pihak-ketiga (frekuensi/port/queen-official)
 * 5) fallback semua kandidat. URL media/CDN/API publik masuk thirdParty.
 */
function pilihDomainUtama(scanned) {
  const statOrigin = new Map();
  const statHost = new Map();
  const thirdParty = /(^|\.)(googleapis\.com|google\.com|gstatic\.com|openai\.com|github\.com|githubusercontent\.com|githubassets\.com|cloudflare\.com|tiktok\.com|whatsapp\.com|wa\.me|t\.me|youtube\.com|youtu\.be|pollinations\.ai|anilist\.co|ngl\.link|tikwm\.com|catbox\.moe|pixhost\.to|pixhost\.org|ipify\.org|ip-api\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|propellerads\.com|popads\.net|popcash\.net|exoclick\.com|juicyads\.com|mgid\.com|taboola\.com|outbrain\.com|adsterra\.com|hilltopads\.net|clickadu\.com|adcash\.com|myanimelist\.net|otakudesu\.ltd|subnime\.com|themoviedb\.org|tmdb\.org|lk21official\.cc|deezer\.com|alquran\.cloud|w3\.org)$/i;
  const kandidat = [];
  for (const t of scanned) {
    const mOrig = /^(https?):\/\/([^\/\s]+)(?:\/.*)?$/i.exec(t);
    if (!mOrig) continue;
    const scheme = mOrig[1].toLowerCase();
    const authority = mOrig[2].toLowerCase();
    const host = authority.replace(/:\d+$/, '');
    const origin = scheme + '://' + authority;
    const portMatch = /:(\d+)$/.exec(authority);
    const port = portMatch ? portMatch[1] : '';
    statOrigin.set(origin, (statOrigin.get(origin) || 0) + 1);
    statHost.set(host, (statHost.get(host) || 0) + 1);
    let skor = statOrigin.get(origin) * 10 + statHost.get(host) * 2;
    if (port && port !== '80' && port !== '443') skor += 60;
    if (scheme === 'http') skor += 20;
    if (/(^|\.)queen-official\.com$/i.test(host)) skor += 30;
    if (/\.(?:workers\.dev|pages\.dev|vercel\.app|netlify\.app)$/i.test(host)) skor += 10;
    const third = thirdParty.test(host) || /^(?:cdn|img|images|image|static|media|assets|files|avatars|upload|uploads)\./i.test(host);
    if (third) skor -= 1000;
    kandidat.push({ origin, host, skor, port, http: scheme === 'http', third });
  }
  const pilih = (arr) => arr.reduce((best, item) => (!best || item.skor > best.skor ? item : best), null);
  const nonStdPort = (k) => Boolean(k.port && k.port !== '80' && k.port !== '443');
  const pilihan = pilih(kandidat.filter((k) => !k.third && k.http && nonStdPort(k)))
    || pilih(kandidat.filter((k) => !k.third && nonStdPort(k)))
    || pilih(kandidat.filter((k) => !k.third && k.http))
    || pilih(kandidat.filter((k) => !k.third))
    || pilih(kandidat);
  return pilihan ? pilihan.origin : (scanned.find((x) => /^https?:\/\//i.test(x)) || scanned[0] || '');
}

const lamaCwd = process.cwd();
process.chdir(project);
try {
  const scanOut = jalankan(d.skripScan(''));
  const m = /SCAN_JSON=([A-Za-z0-9+/=]+)/.exec(scanOut);
  let list = [];
  if (m) { try { list = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')); } catch (_) {} }
  let url = urlDiminta;
  if (!url && list.length) {
    url = pilihDomainUtama(list);
    console.log('[GH-ENCRYPT] Auto-scan domain utama: ' + url);
  }
  const targetList = [];
  const push = (t) => { if (t && !targetList.includes(t)) targetList.push(t); };
  if (url) push(url);
  if (mode === 'server') push(configUrl);
  for (const t of list) push(t);
  if (targetList.length === 0) {
    console.log('[GH-ENCRYPT] Tidak ada URL literal yang perlu dienkripsi.');
  } else {
    const key = [...require('crypto').randomBytes(32)];
    const ciphers = targetList.map((t) => d.encryptDomain(t, key).cipher);
    const helper = d.dartHelper(ciphers, key, mode, { configIndex: mode === 'server' ? targetList.indexOf(configUrl) : -1 });
    const helperPath = path.join(os.tmpdir(), 'queen_enc_dart.txt');
    fs.writeFileSync(helperPath, helper);
    const out = jalankan(d.skripPatch({ targetList, mode }).replaceAll('/tmp/queen_enc_dart.txt', helperPath.replace(/\\/g, '/')));
    console.log('[GH-ENCRYPT] ' + out.trim());
    console.log('[GH-ENCRYPT] URL/domain terenkripsi: ' + targetList.length + ' item (mode ' + mode + ').');
    if (typeof d.skripSanitizeXml === 'function') {
      try {
        const hosts = [...new Set(targetList.map(hitungDomain).filter((h) => h && h.includes('.')))];
        const xmlOut = jalankan(d.skripSanitizeXml(hosts));
        if (xmlOut.trim()) console.log('[GH-ENCRYPT] ' + xmlOut.trim());
      } catch (eXml) { console.log('[GH-ENCRYPT] Sanitize XML gagal: ' + eXml.message); }
    }
    fs.rmSync(helperPath, { force: true });
  }
} finally {
  process.chdir(lamaCwd);
}
