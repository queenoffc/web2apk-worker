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

/** Tahap 1: scan URL/host sensitif di lib/. [DSH-ENCRYPT-v3] */
function skripScan(domain) {
  return `const fs=require('fs');const path=require('path');
const ROOT=process.cwd();const HELPER='queen_enc.dart';const DOMAIN=${JSON.stringify(String(domain || '').toLowerCase())};
function daftar(dir,out){for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(['.git','build','.dart_tool','ios','android','windows','linux','macos','web'].includes(e.name))continue;const f=path.join(dir,e.name);if(e.isDirectory())daftar(f,out);else if(e.name.endsWith('.dart')&&e.name!==HELPER)out.push(f);}return out;}
const literals=[];
for(const f of daftar(path.join(ROOT,'lib'),[])){const s=fs.readFileSync(f,'utf8');const re=/(['"])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])*)\\1/g;let m;while((m=re.exec(s))){const ch=s[m.index-1];if(ch==='r'||ch==='R')continue;literals.push(m[2]);}}
const tokens=[];const set=new Set();
function add(t){t=String(t||'').trim();if(t.length<4||t.length>2000)return;if(!set.has(t)){set.add(t);tokens.push(t);}}
// 1) URL literal penuh tanpa interpolasi -> enkripsi seluruh URL
for(const raw of literals){if(raw.includes('\\\\')||raw.includes('$'))continue;const t=raw.trim();if(/^https?:\\/\\/[^\\s]+$/i.test(t))add(t);}
// 2) Origin dari URL ber-interpolasi (mis. https://host/path/$id) -> enkripsi origin
for(const raw of literals){if(raw.includes('\\\\'))continue;const re=/https?:\\/\\/[^\\s'"$]+/gi;let m;while((m=re.exec(raw))){const o=/^https?:\\/\\/[^\\/\\s'"$?#]+/i.exec(m[0]);if(o)add(o[0]);}}
// 3) Kumpulkan hostname dari token URL dan domain target
const hosts=[];const hset=new Set();
function addHost(h){h=String(h||'').toLowerCase().replace(/^https?:\\/\\//,'').split(/[\\/?#]/)[0].replace(/:\\d+$/,'').replace(/^\\*\\./,'').trim();if(!h||!h.includes('.')||/[\\s$]/.test(h))return;if(!hset.has(h)){hset.add(h);hosts.push(h);}}
if(DOMAIN)addHost(DOMAIN);
for(const t of tokens.slice())addHost(t);
// 3b) Bare domain literal (mis. 'api.domain.com' atau 'domain.id:8080')
const tldRe=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:com|net|org|id|io|xyz|app|dev|site|online|store|my\\.id|co\\.id|ac\\.id|go\\.id|me|ly|gg|sh|cloud|tech|info|biz|icu|top|club|live|link|space|website|fun|pro|shop|asia|one|vip|tk|ml|ga|cf|gq)(?::\\d+)?$/i;
for(const raw of literals){if(raw.includes('\\\\'))continue;const t=raw.trim();if(tldRe.test(t)){add(t);addHost(t);}}

// 4) String literal yang memuat hostname (termasuk tanpa scheme / dengan $)
for(const raw of literals){if(raw.includes('\\\\'))continue;const low=raw.toLowerCase();for(const h of hosts){if(!low.includes(h))continue;const t=raw.trim();if(!raw.includes('$')&&/^https?:\\/\\/[^\\s]+$/i.test(t))add(t);else add(h);}}
// 5) [DSH-ENCRYPT-KEYWORD-v1] Keyword sensitif: API path + pesan yang memuat
//    kata sensitif, plus daftar manual queen_keywords.txt di root project.
const SENS=/password|passwd|token|secret|apikey|api_key|admin|verify|reset|credential|otp|licen[cs]e/i;
function kataSensitif(t){
  if(!t||t.length<8||t.length>300)return false;
  if(/^(?:dart:|package:)/i.test(t))return false;
  if(/^(?:dev\\.flutter|flutter\\.|packages\\.)/i.test(t))return false;
  if(/^[a-z0-9_]+(?:\\.[a-z0-9_]+)+$/i.test(t))return false;
  if(/^\\/api\\//i.test(t))return true;
  return SENS.test(t);
}
for(const raw of literals){if(raw.includes('\\\\'))continue;let t=raw.trim();if(raw.includes('$'))t=t.split('$')[0].trim();if(!kataSensitif(t))continue;add(t);}
try{const kf=path.join(ROOT,'queen_keywords.txt');if(fs.existsSync(kf)){for(const line of fs.readFileSync(kf,'utf8').split(/\\r?\\n/)){const t=line.trim();if(t&&!t.startsWith('#')&&t.length>=4&&t.length<=2000&&!t.includes('\\\\'))add(t);}}}catch(_){}
// 5b) API path di dalam string ber-interpolasi (base + /api/x?y=...)
const reApi=/\\/api\\/[A-Za-z0-9_.\\-\\/]+(?:\\?[A-Za-z0-9_=&%.\\-]*)?/g;
for(const raw of literals){if(raw.includes('\\\\'))continue;let ma;reApi.lastIndex=0;while((ma=reApi.exec(raw))){const t=ma[0].replace(/[.,;:]+$/,'');if(t.length>=6)add(t);}}
console.log('SCAN_JSON='+Buffer.from(JSON.stringify(tokens),'utf8').toString('base64'));
`;
}

/** Tahap 2: ganti URL/host yang ada di targetList menjadi QueenEnc.teks(index). */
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
const diubahConst=new Set();
for(const file of daftar(path.join(ROOT,'lib'),[])){const isi=fs.readFileSync(file,'utf8');const re=/(['"])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])*)\\1/g;const edits=[];const sudahConst=new Set();let m;
 while((m=re.exec(isi))){
  const raw=m[2];const trimmed=raw.trim();
  if(raw.includes('\\\\'))continue;
  const pre=isi[m.index-1];if(pre==='r'||pre==='R')continue;
  let teksLiteral=null;let replaceWhole=false;
  if(!raw.includes('$')&&Object.prototype.hasOwnProperty.call(MAP,trimmed)){teksLiteral='QueenEnc.teks('+MAP[trimmed]+')';replaceWhole=true;}
  else {
   let isiBaru='';let ada=false;
   const keys=Object.keys(MAP).filter((k)=>k&&raw.includes(k)).sort((a,b)=>b.length-a.length);
   const gantiPlain=(seg)=>{let out=seg;for(const k of keys){if(!out.includes(k))continue;out=out.split(k).join('\${QueenEnc.teks('+MAP[k]+')}');ada=true;}return out;};
   let rp=0;
   while(rp<raw.length){
    const dd=raw.indexOf('$',rp);
    if(dd<0){isiBaru+=gantiPlain(raw.slice(rp));break;}
    isiBaru+=gantiPlain(raw.slice(rp,dd));
    if(raw[dd+1]==='{'){let jj=dd+2,dep=1;while(jj<raw.length&&dep>0){if(raw[jj]==='{')dep+=1;else if(raw[jj]==='}')dep-=1;jj+=1;}isiBaru+=raw.slice(dd,jj);rp=jj;}
    else {let jj=dd+1;while(jj<raw.length&&/[A-Za-z0-9_]/.test(raw[jj]))jj+=1;isiBaru+=raw.slice(dd,jj);rp=jj;}
   }
   if(ada)teksLiteral=m[1]+isiBaru+m[1];
  }
  if(teksLiteral===null)continue;
  if(replaceWhole){
    let prev=m.index-1;while(prev>=0&&/\\s/.test(isi[prev]))prev--;
    let next=m.index+m[0].length;while(next<isi.length&&/\\s/.test(isi[next]))next++;
    const beforeAdj=prev>=0&&(isi[prev]==="'"||isi[prev]==='"');
    const afterAdj=next<isi.length&&(isi[next]==="'"||isi[next]==='"');
    if(beforeAdj)teksLiteral='+ '+teksLiteral;
    if(afterAdj)teksLiteral=teksLiteral+' +';
  }
  const __lineStart=isi.lastIndexOf('\\n',m.index)+1;const __lineHead=isi.slice(__lineStart,m.index);
  if(/^\\s*(?:import|export|part|library)\\b/.test(__lineHead))continue;
  const __tail=isi.slice(isi.lastIndexOf(';',m.index)+1,m.index).replace(/\\s+$/,'');
  if(/\\bcase$/.test(__tail)||/\\bfromEnvironment\\s*\\($/.test(__tail)||/@[A-Za-z_][\\w.]*\\s*\\([^)]*$/.test(__tail))continue;
  if(/=\\s*$/.test(__tail)){const __lp=__tail.lastIndexOf('(');const __rp=__tail.lastIndexOf(')');if(__lp>__rp)continue;}
  const cs=isi.lastIndexOf(';',m.index)+1;const before=isi.slice(cs,m.index);const constRe=/\\b(?:static\\s+)?const\\b/g;let mc;let constPos=-1;let constText='';let gagalConst=false;let jumlahConst=0;let namaDeklarasi='';
  while((mc=constRe.exec(before))){
   constPos=cs+mc.index;constText=mc[0];jumlahConst+=1;
   const after=before.slice(mc.index+mc[0].length);const eq=after.indexOf('=');const sp=after.search(/[\\(\\[\\{;]/);
   const decl=eq>0&&(sp<0||eq<sp)&&/^[\\sA-Za-z0-9_$<>,?.]+$/.test(after.slice(0,eq));
   if(jumlahConst>1||!decl){gagalConst=true;break;}
   const namaMatch=/([A-Za-z_$][\\w$]*)\\s*$/.exec(after.slice(0,eq));
   const namaVar=namaMatch?namaMatch[1]:'';
   namaDeklarasi=namaVar;
   const polaDefault=new RegExp('[({,]\\\\s*(?:this\\\\.|super\\\\.)[A-Za-z_$][\\\\w$]*\\\\s*=\\\\s*'+namaVar+'\\\\b');
   if(namaVar&&polaDefault.test(isi)){gagalConst=true;break;}
  }
  if(gagalConst)continue;
  const __urlLike=/^https?:\\/\\//i.test(trimmed)||/^[a-z0-9.-]+\\.[a-z]{2,}(?::\\d+)?$/i.test(trimmed);
  if(constPos>=0&&!__urlLike)continue;
  if(constPos>=0&&!sudahConst.has(constPos)){
   if(namaDeklarasi)diubahConst.add(namaDeklarasi);
   sudahConst.add(constPos);
   edits.push({start:constPos,end:constPos+constText.length,text:/\\bstatic\\s+const\\b/.test(constText)?'static final':'final'});
  }
  edits.push({start:m.index,end:m.index+m[0].length,text:teksLiteral});total+=1;
 }
 if(edits.length===0)continue;
 edits.sort((a,b)=>b.start-a.start);let baru=isi;for(const e of edits){baru=baru.slice(0,e.start)+e.text+baru.slice(e.end);}
 baru=imporHelper(file,baru);fs.writeFileSync(file,baru);diubah.push(path.relative(ROOT,file));
}
// [DSH-ENCRYPT-CONST-DEP-v2] v2: dependensi lewat interpolasi $NAMA/${NAMA} ikut terdeteksi.
// [DSH-ENCRYPT-CONST-DEP-v1] Deklarasi const yang nilainya bergantung pada
// deklarasi yang sudah diubah jadi final harus ikut jadi final (transitif).
// Contoh: EnvConfig.apiBaseUrl (final) -> ApiConfig.baseUrl -> _kBase.
let putaranDep=0;
while(diubahConst.size>0&&putaranDep<8){
 let baruTambah=false;putaranDep+=1;
 for(const file of daftar(path.join(ROOT,'lib'),[])){
  let s=fs.readFileSync(file,'utf8');const reC=/\\b(?:static\\s+)?const\\b/g;let mm;const editsC=[];
  while((mm=reC.exec(s))){
   const pos=mm.index;const after=s.slice(pos+mm[0].length);const eq=after.indexOf('=');const sp=after.search(/[\\(\\{\\[;]/);
   if(eq<=0||(sp>=0&&sp<eq))continue;
   const beforeEq=after.slice(0,eq);if(!/^[\\sA-Za-z0-9_$<>,?.]+$/.test(beforeEq))continue;
   const nm=/([A-Za-z_$][\\w$]*)\\s*$/.exec(beforeEq);if(!nm)continue;
   const semi=after.indexOf(';',eq);if(semi<0)continue;
   const init=after.slice(eq+1,semi);let pakai=false;
   for(const nk of diubahConst){const reN=new RegExp('(^|[^A-Za-z0-9_])'+nk.replace(/[.*+?^\${}()|[\\]\\\\]/g,'\\\\$&')+'([^A-Za-z0-9_$]|$)');if(reN.test(init)){pakai=true;break;}}
   if(!pakai)continue;
   editsC.push({start:pos,end:pos+mm[0].length,text:/\\bstatic\\s+const\\b/.test(mm[0])?'static final':'final',name:nm[1]});
  }
  if(editsC.length){
   editsC.sort((a,b)=>b.start-a.start);for(const e of editsC){s=s.slice(0,e.start)+e.text+s.slice(e.end);}
   fs.writeFileSync(file,s);
   for(const e of editsC){if(!diubahConst.has(e.name)){diubahConst.add(e.name);baruTambah=true;}total+=1;}
  }
 }
 if(!baruTambah)break;
}
if(putaranDep>0)console.log('ENCRYPT_CONST_DEP putaran='+putaranDep+' nama='+diubahConst.size);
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
  let url = String(urlTarget || '').trim();
  const auto = !url;
  const mode = ['dart', 'native', 'server'].includes(opsi.mode) ? opsi.mode : 'dart';
  const configUrl = String(opsi.configUrl || '').trim();
  const pkg = String(opsi.packageName || 'com.web2apk.app').trim();
  const hitungDomain = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim();
  let domain = url ? hitungDomain(url) : '';
  if (url && (!domain || !/\./.test(domain))) return { ok: false, jumlah: 0, mode, log: [`URL "${url}" tidak valid untuk enkripsi domain.`] };
  if (mode === 'server' && !configUrl) return { ok: false, jumlah: 0, mode, log: ['Mode server butuh configUrl (endpoint konfigurasi).'] };

  /* [DSH-ENCRYPT-AUTO-v3] Mode ZIP tidak memberi URL target. Scan tetap
   * dijalankan: semua URL literal/lib yang ditemukan ikut dienkripsi, jadi
   * fitur tidak lagi diam-diam dilewati saat payload.url/domain kosong. */
  const scanned = await scanTarget(ssh, projectPath, domain || '');
  if (auto) {
    if (!scanned.length) return { ok: false, jumlah: 0, mode, log: ['Tidak ada URL http(s) di lib/ yang bisa dienkripsi (atau URL hanya berbentuk variabel).'] };
    /* [DSH-ENCRYPT-DOMAIN-PILIH-v2] Pilih domain utama backend bertingkat:
     * 1) http + port non-standar (mis. bunda.queen-official.com:2026)
     * 2) port non-standar
     * 3) http non-pihak-ketiga
     * 4) non-pihak-ketiga (frekuensi/port/domain queen-official)
     * 5) fallback semua kandidat. URL media/CDN/API publik masuk thirdParty. */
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
    url = pilihan ? pilihan.origin : (scanned.find((x) => /^https?:\/\//i.test(x)) || scanned[0]);
    domain = hitungDomain(url);
    if (!domain || !/\./.test(domain)) return { ok: false, jumlah: 0, mode, log: ['URL hasil scan tidak valid: ' + url] };
    log.push('Auto-scan domain utama: ' + url);
    if (pilihan) log.push('Host terdeteksi: ' + [...statHost.keys()].slice(0, 12).join(', '));
  }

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
  let xmlClean = null;
  if (/ENCRYPT_OK/.test(keluaran)) {
    try {
      const hostsXml = [...new Set(targetList.map(hitungDomain).filter((h) => h && h.includes('.')))];
      const xmlScript = skripSanitizeXml(hostsXml);
      const b64Xml = Buffer.from(xmlScript, 'utf8').toString('base64');
      const xmlRes = await ssh.execCommand(`cd ${JSON.stringify(projectPath)} && echo ${b64Xml} | base64 -d | node -`).catch((error) => ({ code: 1, stdout: '', stderr: error.message }));
      const xmlOut = String(xmlRes.stdout || xmlRes.stderr || '').trim();
      const xm = /XML_CLEAN_OK files=(\d+)/.exec(xmlOut);
      if (xm) { xmlClean = Number(xm[1]); if (xmlClean > 0) log.push('network_security_config dibersihkan: ' + xmlClean + ' file (domain target -> base-config cleartext)'); }
    } catch (eXml) { log.push('Sanitize XML gagal: ' + eXml.message); }
  }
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

/** [DSH-ENCRYPT-XML-v1] Bersihkan host target dari network_security_config.xml.
 *  Domain HTTP (mis. queen-official.com:2000) biasanya terdaftar di sini untuk
 *  mengizinkan cleartext. Ganti domain-config target dengan base-config
 *  cleartextTrafficPermitted=true supaya domain tidak lagi plaintext di APK. */
function skripSanitizeXml(hosts) {
  const daftar = [...new Set((hosts || []).map((x) => String(x || '').toLowerCase().trim()).filter(Boolean))];
  return `const fs=require('fs');const path=require('path');
const ROOT=process.cwd();const HOSTS=${JSON.stringify(daftar)};
function walk(dir,out=[]){let items=[];try{items=fs.readdirSync(dir,{withFileTypes:true});}catch(_){return out;}for(const e of items){if(['build','.gradle','.git','node_modules','.dart_tool'].includes(e.name))continue;const f=path.join(dir,e.name);if(e.isDirectory())walk(f,out);else if(e.name.toLowerCase().endsWith('.xml'))out.push(f);}return out;}
let changed=0;
for(const file of walk(path.join(ROOT,'android'))){let s=fs.readFileSync(file,'utf8');if(!/network[-_]security[-_]config/i.test(s)&&!/network[-_]security[-_]config/i.test(path.basename(file)))continue;let removed=false;let baru=s.replace(/<domain\\b[^>]*>([^<]+)<\\/domain>/gi,(m,isi)=>{const h=isi.trim().toLowerCase().replace(/^https?:\\/\\//,'').replace(/\\/.*$/,'').replace(/:\\d+$/,'');if(HOSTS.some((x)=>h===x||h.endsWith('.'+x))){removed=true;return '';}return m;});if(!removed)continue;baru=baru.replace(/<domain-config\\b[^>]*>\\s*<\\/domain-config>\\s*/gi,'');if(!/<base-config\\b[^>]*cleartextTrafficPermitted\\s*=\\s*["']true["']/i.test(baru)){if(/<base-config\\b/i.test(baru))baru=baru.replace(/cleartextTrafficPermitted\\s*=\\s*["']false["']/i,'cleartextTrafficPermitted="true"');else baru=baru.replace(/(<network-security-config\\b[^>]*>)/i,'$1\\n    <base-config cleartextTrafficPermitted="true" />');}fs.writeFileSync(file,baru);changed+=1;console.log('XML_CLEAN '+path.relative(ROOT,file));}
console.log('XML_CLEAN_OK files='+changed);`;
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
  skripSanitizeXml,
  _internal: { blokChaCha, streamChaCha }
};
