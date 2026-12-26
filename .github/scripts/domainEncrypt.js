'use strict';
/**
 * worker/domainEncrypt.js — AUTO ENCRYPT DOMAIN & URL SENSITIF DI APK.
 * ─────────────────────────────────────────────────────────────────────────
 * [DSH-ENCRYPT-v2]
 * - Cipher: ChaCha20 32-byte key + nonce acak per string (bukan XOR key
 *   berulang 16 byte yang mudah di-recover dari array Dart).
 * - Vault: bukan hanya domain target. Semua literal URL http(s) di lib/ yang
 *   TIDAK memakai interpolasi '$' ikut dienkripsi — termasuk endpoint server,
 *   raw.githubusercontent.com / github.com (config GOJO), API, dll.
 * - Mode:
 *     'dart'   -> key di Dart (masih bisa dibongkar; hanya menyamarkan string).
 *     'native' -> separuh key di Dart, separuh di Kotlin (MethodChannel).
 *     'server' -> seperti native + domain utama bisa diganti dari server.
 */

const crypto = require('crypto');

const MASK = 0xffffffff;
function rotl32(x, n) { return (((x << n) & MASK) | ((x >>> (32 - n)) & MASK)) >>> 0; }
function qr(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32((s[d] ^ s[a]) >>> 0, 16);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32((s[b] ^ s[c]) >>> 0, 12);
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32((s[d] ^ s[a]) >>> 0, 8);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32((s[b] ^ s[c]) >>> 0, 7);
}
/** Blok ChaCha20 RFC 7539 64 byte (counter 32-bit, nonce 12 byte). */
function blokChaCha(key, counter, nonce) {
  if (!key || key.length !== 32) throw new Error('ChaCha20 butuh key 32 byte');
  if (!nonce || nonce.length !== 12) throw new Error('ChaCha20 butuh nonce 12 byte');
  const st = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
  for (let i = 0; i < 8; i += 1) st.push((key[4 * i] | (key[4 * i + 1] << 8) | (key[4 * i + 2] << 16) | (key[4 * i + 3] << 24)) >>> 0);
  st.push(counter >>> 0);
  for (let i = 0; i < 3; i += 1) st.push((nonce[4 * i] | (nonce[4 * i + 1] << 8) | (nonce[4 * i + 2] << 16) | (nonce[4 * i + 3] << 24)) >>> 0);
  const w = st.slice();
  for (let i = 0; i < 10; i += 1) {
    qr(w, 0, 4, 8, 12); qr(w, 1, 5, 9, 13); qr(w, 2, 6, 10, 14); qr(w, 3, 7, 11, 15);
    qr(w, 0, 5, 10, 15); qr(w, 1, 6, 11, 12); qr(w, 2, 7, 8, 13); qr(w, 3, 4, 9, 14);
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 16; i += 1) {
    const v = (w[i] + st[i]) >>> 0;
    out.writeUInt32LE(v, i * 4);
  }
  return out;
}
function streamChaCha(key, nonce, len) {
  const out = Buffer.alloc(len);
  let pos = 0;
  let counter = 1;
  while (pos < len) {
    const blok = blokChaCha(key, counter, nonce);
    const n = Math.min(64, len - pos);
    blok.copy(out, pos, 0, n);
    pos += n;
    counter += 1;
  }
  return out;
}
function enkripsiChaCha(plain, key, nonce) {
  const data = Buffer.from(String(plain), 'utf8');
  const ks = streamChaCha(key, nonce, data.length);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 1) out[i] = data[i] ^ ks[i];
  return out;
}

/** Enkripsi teks -> { cipher: base64(nonce12||ciphertext), key: number[32] }. */
function encryptDomain(plain, keyBytes = null) {
  const teks = String(plain || '');
  if (!teks) return { cipher: '', key: [] };
  let key = keyBytes && keyBytes.length ? [...keyBytes] : null;
  if (key && key.length !== 32) throw new Error('key ChaCha20 harus 32 byte');
  if (!key) key = [...crypto.randomBytes(32)];
  const nonce = crypto.randomBytes(12);
  const ct = enkripsiChaCha(teks, Buffer.from(key), nonce);
  return { cipher: Buffer.concat([nonce, ct]).toString('base64'), key };
}

/** Decode untuk uji / verifikasi cepat di sisi bot. */
function decryptDomain(cipher, key) {
  const data = Buffer.from(String(cipher || ''), 'base64');
  if (data.length < 12) return '';
  const nonce = data.subarray(0, 12);
  const ct = data.subarray(12);
  const ks = streamChaCha(Buffer.from(key), nonce, ct.length);
  const out = Buffer.alloc(ct.length);
  for (let i = 0; i < ct.length; i += 1) out[i] = ct[i] ^ ks[i];
  return out.toString('utf8');
}

/**
 * Helper Dart. ciphers = array base64(nonce||ct). Index 0 = domain utama
 * (dienkripsi urlTarget), index configIndex = configUrl (server mode).
 */
function dartHelper(ciphers, key, mode = 'dart', opsi = {}) {
  const daftar = Array.isArray(ciphers) ? ciphers : [String(ciphers || '')];
  const configIndex = Number.isInteger(opsi.configIndex) ? opsi.configIndex : -1;
  const kunciDart = mode === 'native' ? key.slice(0, Math.floor(key.length / 2)) : key;
  const kepala = [
    '// Dibuat otomatis oleh QUEEN WEB2APK (auto encrypt domain v2).',
    '// JANGAN diubah manual — file ini ditulis ulang setiap build.',
    "import 'dart:convert';",
    mode === 'native' ? "import 'package:flutter/services.dart';" : null,
    (mode === 'server') ? "import 'dart:io';" : null,
    ''
  ].filter((baris) => baris !== null).join('\n');

  const initNative = `  static const MethodChannel _channel = MethodChannel('queen/keys');
  static List<int> _kunci = _k;

  static Future<void> init() async {
    try {
      final sisa = await _channel.invokeMethod<String>('key');
      if (sisa != null && sisa.isNotEmpty) {
        _kunci = <int>[..._k, ...base64.decode(sisa)];
      }
    } catch (_) {}
    _hasil = _dec();
  }

  static bool get siap => _kunci.length == 32;`;

  const initServer = `  static List<int> _kunci = _k;

  static Future<void> init() async {
    _hasil = _dec();
    if (_configIndex < 0 || _configIndex >= _c.length) return;
    final cfg = _hasil![_configIndex];
    if (cfg.isEmpty) return;
    try {
      final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
      final req = await client.getUrl(Uri.parse(cfg));
      final res = await req.close().timeout(const Duration(seconds: 6));
      final body = await res.transform(utf8.decoder).join();
      final data = jsonDecode(body);
      final url = data is Map ? (data['url'] ?? data['domain']) : null;
      if (url is String && url.trim().isNotEmpty) _utama = url.trim();
      client.close(force: true);
    } catch (_) {}
  }

  static bool get siap => _kunci.length == 32;`;

  const initDart = `  static List<int> _kunci = _k;
  static bool get siap => true;`;

  return `${kepala}
class QueenEnc {
  static const List<int> _k = <int>[${kunciDart.join(', ')}];
  static const List<String> _c = <String>[${daftar.map((c) => "'" + String(c).replace(/'/g, "\\'") + "'").join(', ')}];
  static const int _configIndex = ${configIndex};
  static List<String>? _hasil;
  static String? _utama;
${mode === 'native' ? initNative : (mode === 'server' ? initServer : initDart)}

  /// Ambil string terdekripsi ke-index (setelah init untuk mode native/server).
  static String teks(int index) {
    if (_utama != null && index == 0) return _utama!;
    final hasil = _hasil ?? _dec();
    if (index < 0 || index >= hasil.length) return '';
    return hasil[index];
  }

  static int _rotl(int x, int n) => (((x << n) & 0xffffffff) | ((x & 0xffffffff) >> (32 - n))) & 0xffffffff;

  static void _qr(List<int> s, int a, int b, int c, int d) {
    s[a] = (s[a] + s[b]) & 0xffffffff; s[d] = _rotl((s[d] ^ s[a]) & 0xffffffff, 16);
    s[c] = (s[c] + s[d]) & 0xffffffff; s[b] = _rotl((s[b] ^ s[c]) & 0xffffffff, 12);
    s[a] = (s[a] + s[b]) & 0xffffffff; s[d] = _rotl((s[d] ^ s[a]) & 0xffffffff, 8);
    s[c] = (s[c] + s[d]) & 0xffffffff; s[b] = _rotl((s[b] ^ s[c]) & 0xffffffff, 7);
  }

  static List<int> _stream(List<int> key, List<int> nonce, int panjang) {
    final keluar = <int>[];
    var counter = 1;
    while (keluar.length < panjang) {
      final st = <int>[0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
      for (var i = 0; i < 8; i += 1) {
        st.add((key[4 * i] | (key[4 * i + 1] << 8) | (key[4 * i + 2] << 16) | (key[4 * i + 3] << 24)) & 0xffffffff);
      }
      st.add(counter & 0xffffffff);
      for (var i = 0; i < 3; i += 1) {
        st.add((nonce[4 * i] | (nonce[4 * i + 1] << 8) | (nonce[4 * i + 2] << 16) | (nonce[4 * i + 3] << 24)) & 0xffffffff);
      }
      final w = List<int>.from(st);
      for (var i = 0; i < 10; i += 1) {
        _qr(w, 0, 4, 8, 12); _qr(w, 1, 5, 9, 13); _qr(w, 2, 6, 10, 14); _qr(w, 3, 7, 11, 15);
        _qr(w, 0, 5, 10, 15); _qr(w, 1, 6, 11, 12); _qr(w, 2, 7, 8, 13); _qr(w, 3, 4, 9, 14);
      }
      for (var i = 0; i < 16; i += 1) {
        final v = (w[i] + st[i]) & 0xffffffff;
        keluar.add(v & 0xff); keluar.add((v >> 8) & 0xff); keluar.add((v >> 16) & 0xff); keluar.add((v >> 24) & 0xff);
      }
      counter += 1;
    }
    return keluar.sublist(0, panjang);
  }

  static String _satu(String b64) {
    final data = base64.decode(b64);
    if (data.length < 12) return '';
    final nonce = data.sublist(0, 12);
    final ct = data.sublist(12);
    final ks = _stream(_kunci, nonce, ct.length);
    final out = List<int>.generate(ct.length, (i) => ct[i] ^ ks[i]);
    return utf8.decode(out, allowMalformed: true);
  }

  static List<String> _dec() {
    if (_kunci.length != 32) return List<String>.filled(_c.length, '');
    final hasil = <String>[];
    for (final c in _c) { hasil.add(_satu(c)); }
    return hasil;
  }
}
`;
}

/** Kelas Kotlin berisi separuh key (mode native). */
function kotlinKeyClass(key, pkg = 'com.web2apk.app') {
  const separuh = key.slice(Math.floor(key.length / 2));
  const b64 = Buffer.from(separuh).toString('base64');
  return `package ${pkg}

/*
 * Dibuat otomatis oleh QUEEN WEB2APK — separuh kunci dekripsi domain.
 * Separuh lainnya ada di kode Dart, jadi satu file saja tidak cukup.
 */
object QueenKey {
    const val HALF: String = "${b64}"
}
`;
}

/** Tahap 1: scan URL sensitif (http/https, tanpa interpolasi $) di lib/. */
function skripScan(domain) {
  return `const fs=require('fs');const path=require('path');
const ROOT=process.cwd();const HELPER='queen_enc.dart';const DOMAIN=${JSON.stringify(String(domain || '').toLowerCase())};
function daftar(dir,out){for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(['.git','build','.dart_tool','ios','android','windows','linux','macos','web'].includes(e.name))continue;const f=path.join(dir,e.name);if(e.isDirectory())daftar(f,out);else if(e.name.endsWith('.dart')&&e.name!==HELPER)out.push(f);}return out;}
const hasil=[];const ada=new Set();
for(const f of daftar(path.join(ROOT,'lib'),[])){const s=fs.readFileSync(f,'utf8');const re=/(['"])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])*)\\1/g;let m;while((m=re.exec(s))){const raw=m[2];if(raw.includes('$')||raw.includes('\\\\'))continue;const t=raw.trim();if(t.length<8||t.length>2000)continue;if(!/^https?:\\/\\/[^\\s]+$/i.test(t))continue;if(!ada.has(t)){ada.add(t);hasil.push(t);}}}
console.log('SCAN_JSON='+Buffer.from(JSON.stringify(hasil),'utf8').toString('base64'));
`;
}

/** Tahap 2: ganti literal URL yang ada di targetList menjadi QueenEnc.get(index). */
function skripPatch({ targetList, mode = 'dart' }) {
  const map = {};
  targetList.forEach((t, i) => { map[t] = i; });
  return `const fs=require('fs');const path=require('path');
const ROOT=process.cwd();const HELPER='queen_enc.dart';
const MAP=${JSON.stringify(map)};
const MODE=${JSON.stringify(mode)};
function daftar(dir,out){for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(['.git','build','.dart_tool','ios','android','windows','linux','macos','web'].includes(e.name))continue;const f=path.join(dir,e.name);if(e.isDirectory())daftar(f,out);else if(e.name.endsWith('.dart')&&e.name!==HELPER)out.push(f);}return out;}
function imporHelper(file,isi){if(/queen_enc\\.dart/.test(isi))return isi;const rel=path.relative(path.dirname(file),path.join(ROOT,'lib',HELPER)).split(path.sep).join('/');const impor="import '"+ (rel.startsWith('.')?rel:'./'+rel) +"';\\n";const m=/^import [^\\n]+;\\n/m.exec(isi);return m?isi.slice(0,m.index+m[0].length)+impor+isi.slice(m.index+m[0].length):impor+isi;}
fs.writeFileSync(path.join(ROOT,'lib',HELPER),fs.readFileSync('/tmp/queen_enc_dart.txt','utf8'));
let diubah=[];let total=0;
for(const file of daftar(path.join(ROOT,'lib'),[])){const isi=fs.readFileSync(file,'utf8');const re=/(['"])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])*)\\1/g;const edits=[];const sudahConst=new Set();let m;
 while((m=re.exec(isi))){const raw=m[2];if(!Object.prototype.hasOwnProperty.call(MAP,raw.trim()))continue;const start=m.index;const end=start+m[0].length;
  const cs=isi.lastIndexOf(';',start)+1;const before=isi.slice(cs,start);const mc=/\\b(?:static\\s+)?const\\b/.exec(before);
  if(mc){const prefix=isi.slice(cs,cs+mc.index);const decl=/^\\s*(?:@[A-Za-z_][\\w.]*(?:\\([^)]*\\))?\\s*)*(?:static\\s+)?$/.test(prefix);if(!decl)continue;const constPos=cs+mc.index;if(!sudahConst.has(constPos)){sudahConst.add(constPos);edits.push({start:constPos,end:constPos+mc[0].length,text:/\\bstatic\\s+const\\b/.test(mc[0])?'static final':'final'});}}
  edits.push({start:start,end:end,text:'QueenEnc.teks('+MAP[raw.trim()]+')'});total+=1;
 }
 if(edits.length===0)continue;
 edits.sort((a,b)=>b.start-a.start);let baru=isi;for(const e of edits){baru=baru.slice(0,e.start)+e.text+baru.slice(e.end);}
 baru=imporHelper(file,baru);fs.writeFileSync(file,baru);diubah.push(path.relative(ROOT,file));
}
if(MODE!=='dart'){
 for(const file of daftar(path.join(ROOT,'lib'),[])){let isi=fs.readFileSync(file,'utf8');
  if(!/(void|Future<void>)\\s+main\\s*\\(\\s*\\)/.test(isi)||/QueenEnc\\.init\\(\\)/.test(isi))continue;
  isi=isi.replace(/Future<void>\\s+main\\s*\\(\\s*\\)\\s*async\\s*\\{/,'Future<void> main() async {\\n  WidgetsFlutterBinding.ensureInitialized();\\n  await QueenEnc.init();');
  if(!/QueenEnc\\.init\\(\\)/.test(isi))isi=isi.replace(/void\\s+main\\s*\\(\\s*\\)\\s*(async\\s*)?\\{/,'Future<void> main() async {\\n  WidgetsFlutterBinding.ensureInitialized();\\n  await QueenEnc.init();');
  isi=imporHelper(file,isi);fs.writeFileSync(file,isi);diubah.push(path.relative(ROOT,file)+' (main)');}}
console.log('ENCRYPT_OK mode='+MODE+' file='+diubah.length+' item='+total);
`;
}

/** Tahap 1 di VPS: scan daftar URL sensitif. */
async function scanTarget(ssh, projectPath, domain) {
  const b64 = Buffer.from(skripScan(domain), 'utf8').toString('base64');
  const res = await ssh.execCommand(`cd ${JSON.stringify(projectPath)} && echo ${b64} | base64 -d | node -`).catch((e) => ({ code: 1, stdout: '', stderr: e.message }));
  const m = /SCAN_JSON=([A-Za-z0-9+/=]+)/.exec(String(res.stdout || ''));
  if (!m) return [];
  try { return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')); } catch (_) { return []; }
}

/**
 * Terapkan enkripsi domain + URL sensitif ke project di VPS.
 * @param {object} opsi { mode:'dart'|'native'|'server', configUrl, packageName, key }
 */
async function terapkanKeProject(ssh, projectPath, urlTarget, opsi = {}) {
  const log = [];
  const url = String(urlTarget || '').trim();
  const mode = ['dart', 'native', 'server'].includes(opsi.mode) ? opsi.mode : 'dart';
  const configUrl = String(opsi.configUrl || '').trim();
  const pkg = String(opsi.packageName || 'com.web2apk.app').trim();
  if (!url) return { ok: false, jumlah: 0, mode, log: ['URL target kosong — dilewati.'] };
  const domain = url.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim();
  if (!domain || !/\./.test(domain)) return { ok: false, jumlah: 0, mode, log: [`URL "${url}" tidak valid untuk enkripsi domain.`] };
  if (mode === 'server' && !configUrl) return { ok: false, jumlah: 0, mode, log: ['Mode server butuh configUrl (endpoint konfigurasi).'] };

  const scanned = await scanTarget(ssh, projectPath, domain);
  const targetList = [];
  const push = (t) => { if (t && !targetList.includes(t)) { targetList.push(t); return true; } return false; };
  push(url);
  push(configUrl);
  for (const t of scanned) push(t);

  let key = opsi.key && opsi.key.length === 32 ? [...opsi.key] : null;
  const ciphers = [];
  for (let i = 0; i < targetList.length; i += 1) {
    const e = encryptDomain(targetList[i], key);
    if (!key) key = e.key;
    ciphers.push(e.cipher);
  }
  if (!key) key = [...crypto.randomBytes(32)];
  const configIndex = targetList.indexOf(configUrl);
  const helper = dartHelper(ciphers, key, mode, { configIndex });
  const skrip = skripPatch({ targetList, mode });
  const b64Skrip = Buffer.from(skrip, 'utf8').toString('base64');
  const b64Helper = Buffer.from(helper, 'utf8').toString('base64');
  const perintah = [
    `echo ${b64Helper} | base64 -d > /tmp/queen_enc_dart.txt`,
    `cd ${JSON.stringify(projectPath)}`,
    `echo ${b64Skrip} | base64 -d | node -`,
    'rm -f /tmp/queen_enc_dart.txt'
  ].join(' && ');
  const res = await ssh.execCommand(perintah, { cwd: projectPath }).catch((error) => ({ code: 1, stdout: '', stderr: error.message }));
  const keluaran = String(res.stdout || res.stderr || '').trim();
  const cocok = /ENCRYPT_OK[^\n]*file=(\d+)/.exec(keluaran);
  const jumlah = cocok ? Number(cocok[1]) : 0;
  log.push(keluaran.split('\n').filter(Boolean).slice(-2).join(' | ') || '(tidak ada keluaran)');
  let nativeOk = null;
  if (mode === 'native' && /ENCRYPT_OK/.test(keluaran)) {
    const native = await pasangNative(ssh, projectPath, key, pkg);
    native.log.forEach((baris) => log.push(baris));
    nativeOk = native.ok;
  }
  return { ok: /ENCRYPT_OK/.test(keluaran), jumlah, domain, mode, key, targetList, ciphers, nativeOk, log };
}

/** Mode native: tulis QueenKey.kt + sisipkan handler MethodChannel ke MainActivity. */
async function pasangNative(ssh, projectPath, key, pkg = 'com.web2apk.app') {
  const log = [];
  const kelasB64 = Buffer.from(kotlinKeyClass(key, pkg), 'utf8').toString('base64');
  const skrip = `
const fs = require('fs');
const path = require('path');
const ROOT = process.cwd();
const KELAS = Buffer.from('${kelasB64}', 'base64').toString('utf8');
let target = null;
for (const base of ['android/app/src/main/kotlin', 'android/app/src/main/java']) {
  const dir = path.join(ROOT, base);
  if (!fs.existsSync(dir) || target) continue;
  const tumpuk = [dir];
  while (tumpuk.length) {
    const d = tumpuk.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) tumpuk.push(full);
      else if (/^MainActivity\\.(kt|java)$/.test(e.name)) target = full;
    }
    if (target) break;
  }
}
if (!target) { console.log('NATIVE_GAGAL MainActivity tidak ditemukan'); process.exit(0); }
fs.writeFileSync(path.join(path.dirname(target), 'QueenKey.kt'), KELAS);
let isi = fs.readFileSync(target, 'utf8');
if (/queen\\/keys/.test(isi)) { console.log('NATIVE_OK sudah-ada'); process.exit(0); }
const impor = [
  'import io.flutter.embedding.engine.FlutterEngine',
  'import io.flutter.plugin.common.MethodChannel'
].filter((i) => !isi.includes(i)).join('\\n');
if (impor) isi = isi.replace(/^(package [^\\n]+\\n)/m, '$1\\n' + impor + '\\n');
const handlerKt = \`
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "queen/keys").setMethodCallHandler { call, result ->
            if (call.method == "key") result.success(QueenKey.HALF) else result.notImplemented()
        }
    }
\`;
const handlerJava = \`
    @Override
    public void configureFlutterEngine(FlutterEngine flutterEngine) {
        super.configureFlutterEngine(flutterEngine);
        new MethodChannel(flutterEngine.getDartExecutor().getBinaryMessenger(), "queen/keys")
            .setMethodCallHandler((call, result) -> {
                if ("key".equals(call.method)) result.success(QueenKey.HALF); else result.notImplemented();
            });
    }
\`;
const idx = isi.indexOf('class ');
const pos = isi.indexOf('{', idx);
if (pos === -1) { console.log('NATIVE_GAGAL struktur class tidak dikenal'); process.exit(0); }
isi = isi.slice(0, pos + 1) + (target.endsWith('.kt') ? handlerKt : handlerJava) + isi.slice(pos + 1);
fs.writeFileSync(target, isi);
console.log('NATIVE_OK ' + path.relative(ROOT, target));
`.trim();
  const b64 = Buffer.from(skrip, 'utf8').toString('base64');
  const res = await ssh.execCommand(`cd ${JSON.stringify(projectPath)} && echo ${b64} | base64 -d | node -`, { cwd: projectPath }).catch((error) => ({ code: 1, stdout: '', stderr: error.message }));
  const keluaran = String(res.stdout || res.stderr || '').trim();
  log.push(keluaran.split('\n').filter(Boolean).slice(-2).join(' | '));
  return { ok: /NATIVE_OK/.test(keluaran), log };
}

module.exports = {
  encryptDomain,
  decryptDomain,
  dartHelper,
  kotlinKeyClass,
  skripScan,
  skripPatch,
  scanTarget,
  pasangNative,
  terapkanKeProject,
  _internal: { blokChaCha, streamChaCha }
};
