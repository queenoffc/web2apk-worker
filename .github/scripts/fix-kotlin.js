'use strict';
/**
 * [DSH-KOTLIN-AUTOFIX-v2] Dijalankan DI VPS oleh pipeline Android dan FIX ERROR.
 * Perbaikan deterministik:
 *  1. Pindahkan import yang salah letak (sebelum `package`) ke sesudah package.
 *  2. Normalisasi import member extension `Config.addAppHeaders`:
 *     pindahkan fungsinya ke top-level dan pakai import yang benar.
 *  3. Migrasi import android.support lama yang dipakai (ResultReceiver).
 *  4. Tambahkan import android.view.WindowManager bila dipakai tanpa import.
 *  5. Error `Unresolved reference: showAntiUninstallOverlay`: tambahkan helper overlay.
 */
const fs = require('fs');
const path = require('path');
const data = { log: '' };
const root = fs.existsSync(path.join(process.cwd(), 'work', 'project')) ? path.join(process.cwd(), 'work', 'project') : process.cwd();
const log = '';
let prepChanges = 0;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', '.gradle', 'build', 'node_modules', '.dart_tool'].includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.(?:kt|java)$/.test(e.name)) out.push(full);
  }
  return out;
}

const ktFiles = walk(root).filter((f) => f.endsWith('.kt'));

// 1. Import sebelum package + 2. import Config.addAppHeaders yang salah.
for (const file of ktFiles) {
  let s = fs.readFileSync(file, 'utf8');
  let lines = s.split(/\r?\n/);
  let changed = false;
  let pkgIdx = lines.findIndex((l) => /^\s*package\s+[\w.]+\s*$/.test(l));
  if (pkgIdx > 0) {
    const before = lines.slice(0, pkgIdx);
    const importsBefore = before.filter((l) => /^\s*import\s/.test(l));
    const nonImport = before.filter((l) => !/^\s*import\s/.test(l) && !/^\s*$/.test(l) && !/^\s*\/\//.test(l));
    if (importsBefore.length > 0 && nonImport.length === 0) {
      const pkgLine = lines[pkgIdx];
      const rest = lines.slice(pkgIdx + 1);
      lines = [...before.filter((l) => !/^\s*import\s/.test(l)), pkgLine, ...importsBefore, ...rest];
      changed = true;
      prepChanges += 1;
      console.log('KOTLIN_PREP pindah import setelah package: ' + path.basename(file));
    }
  }
  pkgIdx = lines.findIndex((l) => /^\s*package\s+[\w.]+\s*$/.test(l));
  const pkg = pkgIdx >= 0 ? (lines[pkgIdx].match(/package\s+([\w.]+)/) || [])[1] || '' : '';
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*import\s+com\.ff\.modmenu\.pro\.Config\.addAppHeaders\s*$/.test(lines[i])) {
      if (pkg === 'com.ff.modmenu.pro') {
        lines.splice(i, 1);
        console.log('KOTLIN_PREP hapus self-import Config.addAppHeaders: ' + path.basename(file));
      } else {
        lines[i] = 'import com.ff.modmenu.pro.addAppHeaders';
        console.log('KOTLIN_PREP perbaiki import addAppHeaders: ' + path.basename(file));
      }
      changed = true;
      prepChanges += 1;
    }
    // 3. Import android.support.v4.os.ResultReceiver (tidak tersedia di
    // dependency androidx modern). Hapus bila tidak dipakai di file ini.
    if (/^\s*import\s+android\.support\.v4\.os\.ResultReceiver\s*$/.test(lines[i])) {
      const dipakai = lines.some((l, j) => j !== i && !/^\s*import\s/.test(l) && /\bResultReceiver\b/.test(l));
      if (!dipakai) {
        lines.splice(i, 1);
        changed = true; prepChanges += 1;
        console.log('KOTLIN_PREP hapus import lama ResultReceiver: ' + path.basename(file));
        continue;
      }
    }
  }
  if (changed) fs.writeFileSync(file, lines.join('\n'));
}

// Pindahkan member extension addAppHeaders di Config.kt ke top-level supaya
// bisa diimpor sebagai `com.ff.modmenu.pro.addAppHeaders`.
for (const file of ktFiles.filter((f) => /(?:^|[\/\\])Config\.kt$/.test(f))) {
  const s = fs.readFileSync(file, 'utf8');
  const lines = s.split(/\r?\n/);
  const objIdx = lines.findIndex((l) => /^\s*(?:internal\s+|public\s+)?object\s+Config\b/.test(l));
  if (objIdx < 0) continue;
  const fnIdx = lines.findIndex((l) => /\bfun\s+Request\.Builder\.addAppHeaders\s*\(/.test(l));
  if (fnIdx < 0) continue;
  // Pastikan fnIdx berada di dalam blok object Config.
  let od = 0, inside = false, objEnd = -1;
  for (let i = objIdx; i < lines.length; i++) {
    const code = lines[i].replace(/\/\/.*$/, '');
    for (const ch of code) {
      if (ch === '{') { od += 1; inside = true; }
      else if (ch === '}') od -= 1;
    }
    if (inside && od === 0) { objEnd = i; break; }
  }
  if (objEnd < 0 || fnIdx > objEnd) continue;
  // Cari akhir fungsi (brace matching).
  let fd = 0, started = false, fnEnd = -1;
  for (let i = fnIdx; i <= objEnd; i++) {
    const code = lines[i].replace(/\/\/.*$/, '');
    for (const ch of code) {
      if (ch === '{') { fd += 1; started = true; }
      else if (ch === '}') fd -= 1;
    }
    if (started && fd === 0) { fnEnd = i; break; }
  }
  if (fnEnd < 0) continue;
  const member = lines.slice(fnIdx, fnEnd + 1).join('\n');
  const dedented = member.replace(/^\s{4}/gm, '').replace(/\bAPP_TYPE_HEADER\b/g, 'Config.APP_TYPE_HEADER');
  lines.splice(fnIdx, fnEnd - fnIdx + 1);
  // Cari penutup terakhir file lalu tambahkan top-level function.
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last -= 1;
  lines.splice(last + 1, 0, '', dedented);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  prepChanges += 1;
  console.log('KOTLIN_PREP jadikan addAppHeaders top-level: ' + path.basename(file));
}

// 3b. addAppHeaders() hanya untuk okhttp3.Request.Builder, bukan builder lain.
for (const file of ktFiles) {
  let s = fs.readFileSync(file, 'utf8');
  if (!s.includes('.addAppHeaders()')) continue;
  const ns = s.replace(/(LocationSettingsRequest|NetworkRequest)\.Builder\(\)\.addAppHeaders\(\)/g, '$1.Builder()');
  if (ns !== s) {
    fs.writeFileSync(file, ns);
    prepChanges += 1;
    console.log('KOTLIN_PREP hapus addAppHeaders dari builder non-Request: ' + path.basename(file));
  }
}

// 4. WindowManager dipakai tanpa import (mis. ScreenStreamService.kt).
for (const file of ktFiles) {
  let s = fs.readFileSync(file, 'utf8');
  if (!/\bWindowManager\b/.test(s)) continue;
  if (/^\s*import\s+android\.view\.WindowManager\b/m.test(s)) continue;
  if (/^\s*package\s+android\.view\b/m.test(s)) continue;
  if (/\b(?:class|interface|object|typealias)\s+WindowManager\b/.test(s)) continue;
  let lines = s.split(/\r?\n/);
  const pkgIdx = lines.findIndex((l) => /^\s*package\s+[\w.]+\s*$/.test(l));
  if (pkgIdx < 0) continue;
  lines.splice(pkgIdx + 1, 0, 'import android.view.WindowManager');
  fs.writeFileSync(file, lines.join('\n'));
  prepChanges += 1;
  console.log('KOTLIN_PREP tambah import android.view.WindowManager: ' + path.basename(file));
}

// 4b. Dedupe <domain> duplikat di res/xml/network_security_config.xml
// (lintVitalRelease: Duplicate domain names are not allowed).
function walkXml(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', '.gradle', 'build', 'node_modules', '.dart_tool', '.idea'].includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkXml(full, out);
    else if (e.name === 'network_security_config.xml') out.push(full);
  }
  return out;
}
for (const file of walkXml(root)) {
  const s = fs.readFileSync(file, 'utf8');
  const lines = s.split(/\r?\n/);
  const out = [];
  const seen = new Set();
  let changed = false;
  for (const line of lines) {
    if (/<domain-config\b/i.test(line)) seen.clear();
    const dm = line.match(/<domain\b[^>]*>([^<]+)<\/domain>/i);
    if (dm) {
      const key = dm[1].trim().toLowerCase();
      if (seen.has(key)) { changed = true; continue; }
      seen.add(key);
    }
    out.push(line);
  }
  if (changed) {
    fs.writeFileSync(file, out.join('\n'));
    prepChanges += 1;
    console.log('ANDROID_PREP hapus domain duplikat: ' + path.basename(file));
  }
}

// 5. Unresolved reference showAntiUninstallOverlay (dari log error).
const errRe = /e:\s+(?:file:\/\/)?([^\s:]+\.(?:kt|java)):(\d+):(\d+)\s+Unresolved reference:\s*([A-Za-z_]\w*)/g;
const targets = [];
let m;
while ((m = errRe.exec(log))) targets.push({ file: m[1], line: Number(m[2]), col: Number(m[3]), symbol: m[4] });
let overlayAdded = 0;
const seen = new Set();
for (const t of targets) {
  if (t.symbol !== 'showAntiUninstallOverlay') {
    console.log('KOTLIN_FIX skip simbol ' + t.symbol + ' (tidak ada fixer khusus)');
    continue;
  }
  if (seen.has(t.symbol)) continue;
  seen.add(t.symbol);
  const currentFiles = walk(root).filter((f) => f.endsWith('.kt'));
  if (currentFiles.some((f) => /\bfun\s+showAntiUninstallOverlay\s*\(/.test(fs.readFileSync(f, 'utf8')))) continue;
  let file = t.file.startsWith(root + '/') ? t.file : null;
  if (!file) {
    const norm = (p) => p.replace(/\\/g, '/');
    const tf = norm(t.file);
    const marker = tf.indexOf('/app/');
    const suffix = marker >= 0 ? tf.slice(marker) : tf;
    file = currentFiles.find((f) => norm(f).endsWith(suffix)) || null;
  }
  if (!file || !fs.existsSync(file)) { console.log('KOTLIN_FIX file tidak ditemukan ' + t.file); continue; }
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  if (!lines[Math.max(0, t.line - 1)].includes(t.symbol)) { console.log('KOTLIN_FIX baris error tidak cocok'); continue; }
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) { if (lines[i].trim() === '}') { end = i; break; } }
  if (end < 0) { console.log('KOTLIN_FIX penutup class tidak ditemukan'); continue; }
  const helper = [
    '    private var antiUninstallOverlayView: android.view.View? = null',
    '',
    '    private fun showAntiUninstallOverlay() {',
    '        try {',
    '            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M &&',
    '                !android.provider.Settings.canDrawOverlays(this)) return',
    '            val wm = getSystemService(WINDOW_SERVICE) as? android.view.WindowManager ?: return',
    '            try { antiUninstallOverlayView?.let { wm.removeView(it) } } catch (_: Exception) {}',
    '            antiUninstallOverlayView = null',
    '            val tv = android.widget.TextView(this).apply {',
    '                text = "Aplikasi ini dilindungi. Anti-uninstall aktif."',
    '                textSize = 18f',
    '                gravity = android.view.Gravity.CENTER',
    '                setTextColor(android.graphics.Color.WHITE)',
    '                setBackgroundColor(android.graphics.Color.parseColor("#C62828"))',
    '                setPadding(36, 48, 36, 48)',
    '            }',
    '            val type = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O)',
    '                android.view.WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY',
    '            else',
    '                @Suppress("DEPRECATION") android.view.WindowManager.LayoutParams.TYPE_SYSTEM_ALERT',
    '            val params = android.view.WindowManager.LayoutParams(',
    '                android.view.WindowManager.LayoutParams.WRAP_CONTENT,',
    '                android.view.WindowManager.LayoutParams.WRAP_CONTENT,',
    '                type,',
    '                android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or',
    '                    android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or',
    '                    android.view.WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,',
    '                android.graphics.PixelFormat.TRANSLUCENT',
    '            )',
    '            params.gravity = android.view.Gravity.CENTER',
    '            wm.addView(tv, params)',
    '            antiUninstallOverlayView = tv',
    '            mainHandler.postDelayed({',
    '                try { antiUninstallOverlayView?.let { wm.removeView(it) } } catch (_: Exception) {}',
    '                antiUninstallOverlayView = null',
    '            }, 1200L)',
    '        } catch (_: Exception) {}',
    '    }',
    '',
  ];
  lines.splice(end, 0, ...helper);
  fs.writeFileSync(file, lines.join('\n'));
  overlayAdded += 1;
  console.log('KOTLIN_FIX helper showAntiUninstallOverlay ditambahkan ke ' + path.relative(root, file));
}
// 4d. [DSH-KOTLIN-OKHTTP-v1] SslUtils.getUnsafeOkHttpClient() returns
// OkHttpClient.Builder. Assignment tanpa .build() harus difinalisasi supaya
// newCall()/isSuccessful tersedia (mis. SyncWorker.kt).
for (const file of ktFiles) {
  let s = fs.readFileSync(file, 'utf8');
  const asli = s;
  s = s.replace(/((?:val|var)\s+\w+(?:\s*:\s*[\w.<>?]+)?\s*=\s*SslUtils\.getUnsafeOkHttpClient\(\))(?!\s*\.)/g, '$1.build()');
  s = s.replace(/SslUtils\.getUnsafeOkHttpClient\(\)(?=\s*\.newCall\b)/g, 'SslUtils.getUnsafeOkHttpClient().build()');
  if (s !== asli) {
    fs.writeFileSync(file, s);
    prepChanges += 1;
    console.log('KOTLIN_PREP tambah .build() OkHttp: ' + path.basename(file));
  }
}

// 4e. [DSH-KOTLIN-OKHTTP-v1] Tambah import extension OkHttp 4 yang dipakai
// tanpa import (mis. toRequestBody/toMediaType di WsClient.kt).
const okhttpImports = [
  ['toRequestBody', 'import okhttp3.RequestBody.Companion.toRequestBody'],
  ['toMediaType', 'import okhttp3.MediaType.Companion.toMediaType'],
  ['toMediaTypeOrNull', 'import okhttp3.MediaType.Companion.toMediaTypeOrNull'],
  ['asRequestBody', 'import okhttp3.RequestBody.Companion.asRequestBody'],
  ['toResponseBody', 'import okhttp3.ResponseBody.Companion.toResponseBody'],
];
for (const file of ktFiles) {
  let s = fs.readFileSync(file, 'utf8');
  let lines = s.split(/\r?\n/);
  let added = [];
  for (const [fn, imp] of okhttpImports) {
    if (lines.some((l) => l.trim() === imp)) continue;
    const used = lines.some((l) => !/^\s*import\s/.test(l) && l.includes('.' + fn + '('));
    if (!used) continue;
    let pos = lines.findIndex((l) => /^\s*package\s+/.test(l));
    pos = pos >= 0 ? pos + 1 : 0;
    while (pos < lines.length && /^\s*import\s+/.test(lines[pos])) pos += 1;
    lines.splice(pos, 0, imp);
    s = lines.join('\n');
    added.push(fn);
  }
  if (added.length) {
    fs.writeFileSync(file, lines.join('\n'));
    prepChanges += 1;
    console.log('KOTLIN_PREP tambah import OkHttp (' + added.join(', ') + '): ' + path.basename(file));
  }
}

console.log('KOTLIN_FIX_OK added=' + (prepChanges + overlayAdded) + ' targets=' + targets.length + ' prep=' + prepChanges + ' overlay=' + overlayAdded);
