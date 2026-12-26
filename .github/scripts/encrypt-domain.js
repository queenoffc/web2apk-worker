'use strict';
/**
 * [DSH-GH-ENCRYPT-v2] Jalankan vault enkripsi URL (ChaCha20) untuk worker GitHub.
 * Dipanggil workflow sebelum Build APK bila payload.encryptDomain true.
 * Mode 'native' di-fallback ke 'dart' di GitHub (tidak mem-patch Kotlin).
 */
const fs = require('fs');
const path = require('path');
const d = require('./domainEncrypt');

const project = process.argv[2] || 'work/project';
let payload = {};
try { payload = JSON.parse(process.env.PAYLOAD || '{}'); } catch (_) { payload = {}; }
const url = String(payload.url || payload.domain || '').trim();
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

const lamaCwd = process.cwd();
process.chdir(project);
try {
  const scanOut = jalankan(d.skripScan(''));
  const m = /SCAN_JSON=([A-Za-z0-9+/=]+)/.exec(scanOut);
  let list = [];
  if (m) { try { list = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')); } catch (_) {} }
  const targetList = [];
  const push = (t) => { if (t && !targetList.includes(t)) targetList.push(t); };
  if (url) push(url);
  for (const t of list) push(t);
  if (mode === 'server') push(configUrl);
  if (targetList.length === 0) {
    console.log('[GH-ENCRYPT] Tidak ada URL literal yang perlu dienkripsi.');
  } else {
    const key = [...require('crypto').randomBytes(32)];
    const ciphers = targetList.map((t) => d.encryptDomain(t, key).cipher);
    const helper = d.dartHelper(ciphers, key, mode, { configIndex: mode === 'server' ? targetList.indexOf(configUrl) : -1 });
    fs.writeFileSync('/tmp/queen_enc_dart.txt', helper);
    const out = jalankan(d.skripPatch({ targetList, mode }));
    console.log('[GH-ENCRYPT] ' + out.trim());
    console.log('[GH-ENCRYPT] URL/domain terenkripsi: ' + targetList.length + ' item (mode ' + mode + ').');
    fs.rmSync('/tmp/queen_enc_dart.txt', { force: true });
  }
} finally {
  process.chdir(lamaCwd);
}
