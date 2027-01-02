/**
 * prepare-project.js — skrip untuk GitHub Actions milik bot QUEEN WEB2APK.
 * ─────────────────────────────────────────────────────────────────────────
 * Dipanggil oleh workflow build-android.yml / build-flutter.yml. Tugasnya
 * menyiapkan folder `work/project` SEBELUM di-build, persis seperti yang
 * dilakukan worker VPS (worker/projectPrep.js):
 *
 *   mode URL  -> salin template native dari `gh-template/android-native`,
 *                lalu suntik nama aplikasi + URL target
 *   mode ZIP  -> unduh release asset (payload.zipAssetUrl) dan ekstrak
 *
 * Input dari bot (workflow_dispatch):
 *   JOB_ID  : id job
 *   PAYLOAD : JSON string berisi antara lain
 *     { url, appName, buildType, zipAssetUrl, zipReleaseTag, customIcon, ... }
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WORK_DIR = path.resolve('work');
const PROJECT_DIR = path.join(WORK_DIR, 'project');
const NATIVE_TEMPLATE_DIR = path.resolve('gh-template', 'android-native');

function log(...args) {
  console.log('[prepare]', ...args);
}

function readPayload() {
  try {
    return JSON.parse(process.env.PAYLOAD || '{}') || {};
  } catch (error) {
    throw new Error(`PAYLOAD bukan JSON yang valid: ${error.message}`);
  }
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeJavaString(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
}

/** Samakan dengan projectPrep.encodeUrlForTemplate (dibalik lalu base64). */
function encodeUrlForTemplate(url) {
  return Buffer.from(String(url || '').split('').reverse().join(''), 'utf8').toString('base64');
}

/** Kalau hasil ekstrak ZIP hanya berisi satu folder, isinya dinaikkan. */
function hoistSingleFolder(target) {
  const entries = fs.readdirSync(target, { withFileTypes: true }).filter((e) => !e.name.startsWith('__MACOSX'));
  if (entries.length !== 1 || !entries[0].isDirectory()) return;

  const inner = path.join(target, entries[0].name);
  for (const item of fs.readdirSync(inner)) {
    fs.renameSync(path.join(inner, item), path.join(target, item));
  }
  fs.rmdirSync(inner);
  log(`folder induk "${entries[0].name}" dinaikkan ke root project`);
}

function prepareFromTemplate(appName, targetUrl) {
  if (!fs.existsSync(NATIVE_TEMPLATE_DIR)) {
    throw new Error(`Template native tidak ditemukan di ${NATIVE_TEMPLATE_DIR}. ` +
      'Salin folder assets/android-native-template-safe ke gh-template/android-native di repo ini.');
  }

  fs.rmSync(PROJECT_DIR, { recursive: true, force: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.cpSync(NATIVE_TEMPLATE_DIR, PROJECT_DIR, { recursive: true });

  const stringsPath = path.join(PROJECT_DIR, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  const mainActivityPath = path.join(PROJECT_DIR, 'app', 'src', 'main', 'java', 'com', 'web2apk', 'app', 'MainActivity.java');

  const safeName = escapeXml(appName || 'Web2Apk');
  const encodedUrl = encodeUrlForTemplate(targetUrl);
  const fallbackUrl = escapeJavaString(targetUrl || 'https://google.com');

  const strings = fs.readFileSync(stringsPath, 'utf8')
    .replace(/<string name="app_name">.*<\/string>/, `<string name="app_name">${safeName}</string>`);
  fs.writeFileSync(stringsPath, strings, 'utf8');

  let mainActivity = fs.readFileSync(mainActivityPath, 'utf8')
    .replace(/ENCODED_URL_PLACEHOLDER/g, encodedUrl)
    .replace(/private static final String FALLBACK_URL = ".*";/, `private static final String FALLBACK_URL = "${fallbackUrl}";`)
    .replace(/https:\/\/google\.com/g, fallbackUrl);
  fs.writeFileSync(mainActivityPath, mainActivity, 'utf8');

  log(`project dibuat dari template • nama="${safeName}" • url="${targetUrl}"`);
}

function downloadZipProject(assetUrl) {
  const zipPath = path.join(WORK_DIR, 'project.zip');
  fs.mkdirSync(WORK_DIR, { recursive: true });

  log('mengunduh ZIP project dari release asset...');
  execFileSync('curl', [
    '-fsSL',
    '-H', `Authorization: Bearer ${process.env.GITHUB_TOKEN || ''}`,
    '-H', 'Accept: application/octet-stream',
    '-o', zipPath,
    assetUrl
  ], { stdio: 'inherit' });

  fs.rmSync(PROJECT_DIR, { recursive: true, force: true });
  fs.mkdirSync(PROJECT_DIR, { recursive: true });
  execFileSync('unzip', ['-q', '-o', zipPath, '-d', PROJECT_DIR], { stdio: 'inherit' });
  hoistSingleFolder(PROJECT_DIR);
  log(`ZIP diekstrak ke ${PROJECT_DIR}`);
}

function writeLocalProperties() {
  const sdkDir = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME;
  if (!sdkDir) return;
  const file = path.join(PROJECT_DIR, 'local.properties');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^sdk\.dir=/m.test(existing)) return;
  fs.writeFileSync(file, `${existing}${existing.endsWith('\n') || !existing ? '' : '\n'}sdk.dir=${sdkDir}\n`, 'utf8');
  log(`local.properties ditulis (sdk.dir=${sdkDir})`);
}

const ICON_SPECS = [
  { dir: 'mipmap-mdpi', size: 48 },
  { dir: 'mipmap-hdpi', size: 72 },
  { dir: 'mipmap-xhdpi', size: 96 },
  { dir: 'mipmap-xxhdpi', size: 144 },
  { dir: 'mipmap-xxxhdpi', size: 192 }
];

/** ImageMagick ('convert') tersedia di runner GitHub ubuntu-latest. */
function adaConvert() {
  try {
    execFileSync('which', ['convert'], { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Pasang icon kustom ke semua folder mipmap.
 * Ada ImageMagick -> di-resize sesuai density; kalau tidak -> disalin apa adanya
 * (Android akan men-skala sendiri, hasilnya tetap muncul).
 */
function applyIcon(iconPath) {
  const pakaiConvert = adaConvert();
  let jumlah = 0;

  for (const spec of ICON_SPECS) {
    const dir = path.join(resBaseDir(), spec.dir); // [DSH-LAUNCHER-ICON-v1]
    fs.mkdirSync(dir, { recursive: true });
    const launcher = path.join(dir, 'ic_launcher.png');

    try {
      if (pakaiConvert) {
        execFileSync('convert', [
          iconPath,
          '-resize', `${spec.size}x${spec.size}^`,
          '-gravity', 'center',
          '-extent', `${spec.size}x${spec.size}`,
          launcher
        ], { stdio: 'inherit' });
      } else {
        fs.copyFileSync(iconPath, launcher);
      }

      if (!fs.existsSync(launcher) || fs.statSync(launcher).size === 0) {
        throw new Error('hasil icon kosong');
      }

      fs.copyFileSync(launcher, path.join(dir, 'ic_launcher_round.png'));
      jumlah += 1;

      // Varian .jpg bisa menutupi .png -> buang.
      for (const f of fs.readdirSync(dir)) {
        if (/^ic_launcher.*\.jpe?g$/i.test(f)) fs.rmSync(path.join(dir, f), { force: true });
      }
    } catch (error) {
      log(`icon ${spec.dir} gagal: ${error.message}`);
    }
  }

  log(`icon kustom dipasang ke ${jumlah}/${ICON_SPECS.length} folder mipmap (${pakaiConvert ? 'resize ImageMagick' : 'salin apa adanya'})`);
  return jumlah;
}


/** [DSH-LAUNCHER-ICON-v1] Folder res: Flutter ZIP = android/app/..., template native = app/... */
function resBaseDir() {
  const flutterRes = path.join(PROJECT_DIR, 'android', 'app', 'src', 'main', 'res');
  if (fs.existsSync(path.join(PROJECT_DIR, 'pubspec.yaml')) || fs.existsSync(flutterRes)) return flutterRes;
  return path.join(PROJECT_DIR, 'app', 'src', 'main', 'res');
}

/**
 * [DSH-LAUNCHER-ICON-v1] Banyak user cuma mengganti ikon di assets (sesuai
 * flutter_launcher_icons di pubspec) tanpa menjalankan generatornya, jadi
 * ic_launcher di mipmap masih bawaan base. Kalau pubspec menyebut
 * flutter_launcher_icons + image_path dan file-nya ada, buat ulang ikon
 * mipmap dari file itu. Icon kustom dari bot tetap menang (dipanggil sesudah).
 */
function applyLauncherIconFromAssets() {
  const pubspecPath = path.join(PROJECT_DIR, 'pubspec.yaml');
  if (!fs.existsSync(pubspecPath)) return 0;
  const pubspec = fs.readFileSync(pubspecPath, 'utf8');
  if (!/flutter_launcher_icons\s*:/.test(pubspec)) return 0;
  const m = pubspec.match(/image_path(?:_android)?\s*:\s*['"]?([^'"\n#]+)['"]?/);
  if (!m) return 0;
  const iconRel = m[1].trim();
  const iconPath = path.join(PROJECT_DIR, iconRel);
  if (!fs.existsSync(iconPath) || fs.statSync(iconPath).size === 0) {
    log('flutter_launcher_icons: file ikon ' + iconRel + ' tidak ada, ikon mipmap tidak diubah');
    return 0;
  }
  log('flutter_launcher_icons: membuat ulang ikon mipmap dari ' + iconRel);
  return applyIcon(iconPath);
}

/** Unduh icon kustom dari release asset (pola sama seperti ZIP project). */
function downloadIcon(assetUrl) {
  const iconPath = path.join(WORK_DIR, 'icon.png');
  fs.mkdirSync(WORK_DIR, { recursive: true });

  log('mengunduh icon kustom dari release asset...');
  execFileSync('curl', [
    '-fsSL',
    '-H', `Authorization: Bearer ${process.env.GITHUB_TOKEN || ''}`,
    '-H', 'Accept: application/octet-stream',
    '-o', iconPath,
    assetUrl
  ], { stdio: 'inherit' });

  return iconPath;
}


/**
 * [DSH-DESUGAR-v1] Error ':app:l8DexDesugarLibRelease' -> "Error: No source
 * specified" terjadi saat desugar_jdk_libs lama dipakai AGP 8.x + JDK 17.
 * Naikkan versi desugar_jdk_libs ke 2.1.5 di build.gradle(.kts) dan katalog.
 */
function fixDesugarVersions() {
  const versi = '2.1.5';
  const target = [
    'android/app/build.gradle',
    'android/app/build.gradle.kts',
    'android/build.gradle',
    'android/build.gradle.kts',
    'android/gradle/libs.versions.toml'
  ];
  let berubah = 0;
  for (const rel of target) {
    const file = path.join(PROJECT_DIR, rel);
    if (!fs.existsSync(file)) continue;
    const asli = fs.readFileSync(file, 'utf8');
    let isi = asli
      .replace(/com\.android\.tools:desugar_jdk_libs:[0-9][0-9A-Za-z._-]*/g, 'com.android.tools:desugar_jdk_libs:' + versi)
      .replace(/(desugar_jdk_libs?\s*=\s*)['"][^'"]*['"]/g, (m, p1) => p1 + '"' + versi + '"');
    if (isi !== asli) { fs.writeFileSync(file, isi); berubah += 1; }
  }
  if (berubah) log('desugar_jdk_libs -> ' + versi + ' (' + berubah + ' file)');
}

/**
 * [DSH-DEXPROP-v1] AGP 8.3+ menghapus opsi android.enableDexingArtifactTransform.
 * Kalau masih ada di gradle.properties, build gagal:
 *   "The option 'android.enableDexingArtifactTransform' is deprecated ... removed in 8.3"
 */
function fixDeprecatedGradleProps() {
  const targets = [
    'android/gradle.properties',
    'android/app/gradle.properties',
    'gradle.properties'
  ];
  let berubah = 0;
  for (const rel of targets) {
    const file = path.join(PROJECT_DIR, rel);
    if (!fs.existsSync(file)) continue;
    const asli = fs.readFileSync(file, 'utf8');
    const isi = asli
      .split(/\r?\n/)
      .filter((b) => !/^\s*android\.enableDexingArtifactTransform\s*=/.test(b))
      .join('\n');
    if (isi !== asli) { fs.writeFileSync(file, isi); berubah += 1; }
  }
  if (berubah) log('properti deprecated android.enableDexingArtifactTransform dihapus (' + berubah + ' file)');
}

/**
 * [DSH-ICON-PNG-v1] Buat PNG valid sederhana (warna solid) tanpa dependensi.
 */
function buatPngSolid(lebar, tinggi, r, g, b) {
  const zlib = require('zlib');
  const crcTabel = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTabel[n] = c >>> 0;
  }
  const crc = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTabel[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (tipe, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const tipeBuf = Buffer.from(tipe, 'ascii');
    const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc(Buffer.concat([tipeBuf, data])), 0);
    return Buffer.concat([len, tipeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(lebar, 0); ihdr.writeUInt32BE(tinggi, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const baris = Buffer.alloc((lebar * 3 + 1) * tinggi);
  for (let y = 0; y < tinggi; y += 1) {
    const off = y * (lebar * 3 + 1);
    baris[off] = 0;
    for (let x = 0; x < lebar; x += 1) {
      baris[off + 1 + x * 3] = r;
      baris[off + 2 + x * 3] = g;
      baris[off + 3 + x * 3] = b;
    }
  }
  const idat = zlib.deflateSync(baris, { level: 9 });

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * [DSH-ICON-PNG-v1] Perbaiki file .png rusak di res/ (AAPT2 "file failed to compile").
 */
function fixCorruptIcons() {
  const resDir = path.join(PROJECT_DIR, 'android', 'app', 'src', 'main', 'res');
  if (!fs.existsSync(resDir)) return;

  const ukuranMap = { 'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96, 'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192 };
  let diperbaiki = 0;
  let dicek = 0;

  const jalan = (dir) => {
    let isi = [];
    try { isi = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of isi) {
      const penuh = path.join(dir, e.name);
      if (e.isDirectory()) { jalan(penuh); continue; }

      if (e.name.endsWith('.9.png')) continue; /* nine-patch punya format khusus, jangan diganti */
      if (!/\.png$/i.test(e.name)) continue;

      dicek += 1;
      let data = null;
      try { data = fs.readFileSync(penuh); } catch (_) { data = null; }
      const valid = data && data.length > 8
        && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
        && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a;

      if (valid) continue;

      const namaFolder = path.basename(dir);
      const ukuran = ukuranMap[namaFolder] || 48;
      try {
        fs.writeFileSync(penuh, buatPngSolid(ukuran, ukuran, 37, 99, 235));
        diperbaiki += 1;
        log(`icon rusak diganti PNG valid: ${path.relative(PROJECT_DIR, penuh)} (${data ? data.length : 0} byte)`);
      } catch (error) {
        log(`gagal memperbaiki icon ${path.relative(PROJECT_DIR, penuh)}: ${error.message}`);
      }
    }
  };

  jalan(resDir);
  if (diperbaiki > 0) log(`[ICON] ${diperbaiki} dari ${dicek} PNG rusak diperbaiki`);
}


/**
 * [DSH-DESUGAR-DSL-v2] Samakan nama properti desugaring sesuai DSL.
 * Flutter/AGP bisa menulis 'setCoreLibraryDesugaringEnabled(true)' atau
 * 'isCoreLibraryDesugaringEnabled = true' di build.gradle.kts -> error
 * "Unresolved reference: setCoreLibraryDesugaringEnabled".
 * Kotlin DSL yang benar (AGP baru): coreLibraryDesugaringEnabled = true
 * Groovy DSL: coreLibraryDesugaringEnabled true
 */
function fixDesugaringDsl() {
  const target = [
    'android/app/build.gradle',
    'android/app/build.gradle.kts',
    'android/build.gradle',
    'android/build.gradle.kts'
  ];
  let berubah = 0;
  for (const rel of target) {
    const file = path.join(PROJECT_DIR, rel);
    if (!fs.existsSync(file)) continue;
    const asli = fs.readFileSync(file, 'utf8');
    let isi = asli;
    const isKts = rel.endsWith('.kts');
    if (isKts) {
      /* [DSH-DESUGAR-DSL-v3] Kotlin DSL (AGP 8.x) propertinya isCoreLibraryDesugaringEnabled.
       * coreLibraryDesugaringEnabled = true -> Unresolved reference di .kts. */
      isi = isi
        .replace(/setCoreLibraryDesugaringEnabled\(\s*(true|false)\s*\)/g, 'isCoreLibraryDesugaringEnabled = $1')
        .replace(/\bcoreLibraryDesugaringEnabled\s*=\s*(true|false)/g, 'isCoreLibraryDesugaringEnabled = $1')
        .replace(/\bisCoreLibraryDesugaringEnabled\b/g, 'isCoreLibraryDesugaringEnabled');
    } else {
      isi = isi
        .replace(/setCoreLibraryDesugaringEnabled\(\s*(true|false)\s*\)/g, 'coreLibraryDesugaringEnabled $1')
        .replace(/\bisCoreLibraryDesugaringEnabled\s*=\s*(true|false)/g, 'coreLibraryDesugaringEnabled $1')
        .replace(/\bisCoreLibraryDesugaringEnabled\b/g, 'coreLibraryDesugaringEnabled')
        .replace(/\bcoreLibraryDesugaringEnabled\s*=\s*(true|false)/g, 'coreLibraryDesugaringEnabled $1');
    }
    if (isi !== asli) { fs.writeFileSync(file, isi); berubah += 1; }
  }
  if (berubah) log('DSL desugaring dinormalkan (' + berubah + ' file)');
}


/**
 * [DSH-GH-AGP-UPGRADE-v1] Flutter baru (3.50.x, dipakai saat paket butuh Dart
 * lebih baru) menolak AGP lama dengan error:
 *   ApplicationExtension.getDefaultConfig()
 * Sama seperti VPS: naikkan AGP ke 8.12.0, Kotlin ke 2.1.20, Gradle wrapper ke 8.14.
 * Hanya menaikkan versi yang lebih lama (tidak menurunkan yang lebih baru).
 */
function fixAgpUntukFlutterBaru() {
  const target = [
    'android/build.gradle', 'android/build.gradle.kts',
    'android/settings.gradle', 'android/settings.gradle.kts',
    'android/app/build.gradle', 'android/app/build.gradle.kts',
    'android/gradle/libs.versions.toml'
  ];
  const cmpVersi = (a, b) => {
    const pa = String(a || '0').split(/[^0-9]+/).filter(Boolean).map(Number);
    const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d !== 0) return d > 0 ? 1 : -1;
    }
    return 0;
  };
  const naik = (lama, minimal, targetBaru) => {
    if (!lama) return targetBaru;
    return cmpVersi(lama, minimal) < 0 ? targetBaru : lama;
  };
  let berubah = 0;
  for (const rel of target) {
    const file = path.join(PROJECT_DIR, rel);
    if (!fs.existsSync(file)) continue;
    let isi = fs.readFileSync(file, 'utf8');
    const asli = isi;
    // plugin id di plugins { } atau settings pluginManagement
    isi = isi.replace(/((?:id\s*\(?\s*)?['"]com\.android\.(?:application|library)['"]\s*\)?\s*version\s*['"])([^'"]+)(['"])/g,
      (m, a, v, c) => a + naik(v, '8.12.0', '8.12.0') + c);
    isi = isi.replace(/(com\.android\.tools\.build:gradle:)([0-9][^'"\s]*)/g,
      (m, a, v) => a + naik(v, '8.12.0', '8.12.0'));
    isi = isi.replace(/((?:id\s*\(?\s*)?['"]org\.jetbrains\.kotlin\.android['"]\s*\)?\s*version\s*['"])([^'"]+)(['"])/g,
      (m, a, v, c) => a + naik(v, '2.1.20', '2.1.20') + c);
    isi = isi.replace(/(org\.jetbrains\.kotlin:kotlin-gradle-plugin:)([0-9][^'"\s]*)/g,
      (m, a, v) => a + naik(v, '2.1.20', '2.1.20'));
    isi = isi.replace(/(ext\.kotlin_version\s*=\s*['"])([^'"]+)(['"])/g, (m, a, v, c) => a + naik(v, '2.1.20', '2.1.20') + c);
    isi = isi.replace(/(^|[^a-zA-Z_])kotlin_version\s*=\s*['"]([^'"]+)(['"])/g, (m, p1, v, c) => p1 + 'kotlin_version = "' + naik(v, '2.1.20', '2.1.20') + '"');
    // versi di libs.versions.toml
    isi = isi.replace(/^(agp\s*=\s*["'])([^"']+)(["'])/gm, (m, a, v, c) => a + naik(v, '8.12.0', '8.12.0') + c);
    isi = isi.replace(/^(kotlin\s*=\s*["'])([^"']+)(["'])/gm, (m, a, v, c) => a + naik(v, '2.1.20', '2.1.20') + c);
    if (isi !== asli) { fs.writeFileSync(file, isi); berubah += 1; }
  }
  // Gradle wrapper minimal 8.14
  const wrap = path.join(PROJECT_DIR, 'android/gradle/wrapper/gradle-wrapper.properties');
  if (fs.existsSync(wrap)) {
    let w = fs.readFileSync(wrap, 'utf8');
    const asli = w;
    w = w.replace(/gradle-[0-9][0-9.]*(?:-[a-z]+)?\.zip/g, 'gradle-8.14-bin.zip');
    if (w !== asli) { fs.writeFileSync(wrap, w); berubah += 1; }
  }
  if (berubah) log('AGP/Kotlin/Gradle untuk Flutter baru diperbarui (' + berubah + ' file)');
}


/**
 * [DSH-GH-MISSING-PKG-v1] Sama seperti auto-fix VPS: jika kode Dart mengimpor
 * 'package:X/...' tapi X tidak terdaftar di pubspec.yaml (mis. google_fonts,
 * flutter_file_dialog), tambahkan 'X: any' ke dependencies sebelum flutter pub get.
 */
function fixSmartQuotes() {
  const root=path.join(PROJECT_DIR,'lib');if(!fs.existsSync(root))return;
  const stack=[root];let changed=0;
  while(stack.length){const dir=stack.pop();let items=[];try{items=fs.readdirSync(dir,{withFileTypes:true});}catch(_){continue;}
    for(const e of items){if(['build','.dart_tool','.git','node_modules'].includes(e.name))continue;const full=path.join(dir,e.name);if(e.isDirectory())stack.push(full);else if(e.name.endsWith('.dart')&&e.name!=='queen_enc.dart'){let s='';try{s=fs.readFileSync(full,'utf8');}catch(_){continue;}const ns=perbaikiSmartQuotesDart(s);if(ns!==s){fs.writeFileSync(full,ns);changed+=1;log('smart quotes diperbaiki: '+path.relative(PROJECT_DIR,full));}}}
  }
  if(changed)log('smart quotes Unicode diperbaiki: '+changed+' file Dart');
}

function fixMissingPackages() {
  const pubFile = path.join(PROJECT_DIR, 'pubspec.yaml');
  if (!fs.existsSync(pubFile)) return;
  let isi = fs.readFileSync(pubFile, 'utf8');
  // [DSH-GH-MISSING-PKG-v2] *_example bukan package pub.dev; entry ini bisa
  // muncul dari scan folder example/ atau pubspec sisa. Hapus yang 'any'.
  const isiBersih = isi.replace(/^[ \t]*[a-z0-9_]+_example[ \t]*:[ \t]*any[ \t]*(?:#.*)?\r?\n/gm, '');
  if (isiBersih !== isi) { isi = isiBersih; fs.writeFileSync(pubFile, isi); log('hapus dependency *_example: any dari pubspec'); }
  const namaSendiri = (/^name:\s*([^\s#]+)/m.exec(isi) || [])[1] || '';
  const skip = new Set(['flutter', 'flutter_test', 'flutter_localizations', 'flutter_driver', 'integration_test', 'sky_engine', 'flutter_web_plugins', 'flutter_plugin_android_lifecycle', namaSendiri]);
  const dipakai = new Set();
  const jalan = (dir) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const item of items) {
      const penuh = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (['build', '.dart_tool', '.git', 'node_modules'].includes(item.name)) continue;
        jalan(penuh);
      } else if (item.isFile() && item.name.endsWith('.dart')) {
        let kode = '';
        try { kode = fs.readFileSync(penuh, 'utf8'); } catch (_) { continue; }
        for (const m of kode.matchAll(/package:([a-z0-9_]+)\//g)) dipakai.add(m[1]);
      }
    }
  };
  // [DSH-GH-MISSING-PKG-v2] Hanya lib/ aplikasi; jangan scan example/ atau test/
  // yang bisa memunculkan package:*_example lalu ditambahkan ke pubspec.
  const dirLib = path.join(PROJECT_DIR, 'lib');
  if (fs.existsSync(dirLib)) jalan(dirLib);
  const ditulis = new Set();
  for (const m of isi.matchAll(/^[ \t]+([a-zA-Z0-9_]+)\s*:/gm)) ditulis.add(m[1]);
  // package yang dirujuk di pubspec (path/git/name di root) juga dianggap ada
  const ditulisRoot = new Set();
  for (const m of isi.matchAll(/^([a-zA-Z0-9_]+)\s*:/gm)) ditulisRoot.add(m[1]);
  const hilang = [...dipakai].filter((n) => /^[a-z0-9_]+$/.test(n) && !skip.has(n) && !ditulis.has(n) && !ditulisRoot.has(n) && !n.endsWith('_example'));
  if (hilang.length === 0) return;
  const mDep = /^dependencies:\s*$/m.exec(isi);
  if (!mDep) return;
  const idx = mDep.index + mDep[0].length;
  const tambahan = '\n' + hilang.map((n) => '  ' + n + ': any').join('\n');
  isi = isi.slice(0, idx) + tambahan + isi.slice(idx);
  fs.writeFileSync(pubFile, isi);
  log('dependency hilang ditambahkan ke pubspec: ' + hilang.join(', '));
}


/**
 * [DSH-GH-COMPILESDK-36-v1] Plugin/AndroidX terbaru (activity 1.12, core 1.18,
 * navigationevent) mewajibkan compileSdk 36. Kalau project masih 35 atau pakai
 * 'flutter.compileSdkVersion' (yang di Flutter ini = 35), checkReleaseAarMetadata
 * gagal. Naikkan compileSdk app/root jadi 36.
 */
function fixCompileSdk36() {
  const files = [
    'android/app/build.gradle.kts', 'android/app/build.gradle',
    'android/build.gradle.kts', 'android/build.gradle'
  ];
  let berubah = 0;
  for (const rel of files) {
    const file = path.join(PROJECT_DIR, rel);
    if (!fs.existsSync(file)) continue;
    let isi = fs.readFileSync(file, 'utf8');
    const asal = isi;
    if (file.endsWith('.kts')) {
      isi = isi.replace(/^([ \t]*)(compileSdk|compileSdkVersion)[ \t]*=[ \t]*[^\r\n]+/gm, '$1compileSdk = 36');
      isi = isi.replace(/^([ \t]*)(compileSdk|compileSdkVersion)[ \t]+[^=\r\n][^\r\n]*/gm, '$1compileSdk = 36');
    } else {
      isi = isi.replace(/^([ \t]*)(compileSdk|compileSdkVersion)(\s*=\s*|\s+)[^\r\n]+/gm, '$1compileSdk 36');
    }
    if (isi !== asal) { fs.writeFileSync(file, isi); berubah += 1; log('compileSdk -> 36: ' + rel); }
  }
  if (berubah) log('compileSdk 36 diterapkan (' + berubah + ' file)');
}

/**
 * [DSH-GH-WRAPPER-JAR-v1] ZIP Android native sering tidak menyertakan
 * gradle/wrapper/gradle-wrapper.jar (hanya gradlew + properties). Tanpa jar,
 * ./gradlew gagal: Could not find or load main class
 * org.gradle.wrapper.GradleWrapperMain. Salin jar dari template native.
 */
function restoreGradleWrapperJar() {
  const tplJar = path.resolve('gh-template', 'android-native', 'gradle', 'wrapper', 'gradle-wrapper.jar');
  if (!fs.existsSync(tplJar)) { log('template gradle-wrapper.jar tidak ada; lewati restore wrapper'); return; }
  const roots = new Set();
  const tambahRoot = (dir) => {
    if (fs.existsSync(path.join(dir, 'gradlew'))) roots.add(path.resolve(dir));
  };
  tambahRoot(PROJECT_DIR);
  tambahRoot(path.join(PROJECT_DIR, 'android'));
  const cari = (dir, depth) => {
    if (depth > 4) return;
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const it of items) {
      if (!it.isDirectory() || ['build', '.git', '.gradle', 'node_modules'].includes(it.name)) continue;
      const full = path.join(dir, it.name);
      tambahRoot(full);
      cari(full, depth + 1);
    }
  };
  cari(PROJECT_DIR, 0);
  for (const root of roots) {
    const target = path.join(root, 'gradle', 'wrapper', 'gradle-wrapper.jar');
    let perlu = !fs.existsSync(target);
    if (!perlu) { try { perlu = fs.statSync(target).size === 0; } catch (_) { perlu = true; } }
    if (perlu) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(tplJar, target);
      log('gradle-wrapper.jar dipulihkan dari template: ' + path.relative(PROJECT_DIR, target));
    }
  }
}

/**
 * [DSH-PUB-CONFLICT-v1] Selaraskan dengan worker VPS: konflik
 * http ^0.13.5 vs cached_network_image ^3.4.1 (lewat flutter_cache_manager
 * butuh http ^1.2.2) diselesaikan dengan naikkan constraint http ke ^1.2.2.
 */
function fixPubHttpConflict() {
  const file = path.join(PROJECT_DIR, 'pubspec.yaml');
  if (!fs.existsSync(file)) return;
  let isi = fs.readFileSync(file, 'utf8');
  if (!/^\s*cached_network_image\s*:/m.test(isi)) return;
  const mHttp = /^(\s*)http\s*:\s*([^\r\n#]+)/m.exec(isi);
  if (!mHttp) return;
  const conHttp = String(mHttp[2] || '').trim();
  // hanya constraint http major 0 (mis. ^0.13.5 / >=0.13.0 <0.14.0)
  if (!/(?:\^|>=?)?\s*0\./.test(conHttp)) return;
  isi = isi.replace(/^(\s*)http\s*:\s*[^\r\n#]+/m, '$1http: ^1.2.2');
  fs.writeFileSync(file, isi);
  log('konflik pub: http ' + conHttp + ' -> ^1.2.2 (cached_network_image butuh http ^1.2.2)');
}

/** [DSH-CRLF-GRADLEW-v1] ZIP dari Windows bisa membawa gradlew CRLF;
 *  shebang jadi 'env: sh\r' (exit 127). Normalisasi ke LF sebelum build. */
function normalizeGradlewCRLF() {
  if (!fs.existsSync(PROJECT_DIR)) return;
  const stack = [PROJECT_DIR];
  let changed = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (['.git', 'build', 'node_modules', '.gradle'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name === 'gradlew') {
        const buf = fs.readFileSync(full);
        if (buf.includes('\r\n')) {
          fs.writeFileSync(full, buf.toString('utf8').replace(/\r\n/g, '\n'));
          changed += 1;
          log('normalize CRLF gradlew: ' + path.relative(PROJECT_DIR, full));
        }
      }
    }
  }
  if (changed) log('gradlew dinormalisasi CRLF -> LF: ' + changed + ' file');
}

function perbaikiSmartQuotesDart(s) {
  let out='';let i=0;
  while(i<s.length){
    const ch=s[i];
    if(ch==='/'&&s[i+1]==='/'){let j=s.indexOf('\n',i);if(j<0)j=s.length;out+=s.slice(i,j);i=j;continue;}
    if(ch==='/'&&s[i+1]==='*'){let j=s.indexOf('*/',i+2);j=j<0?s.length:j+2;out+=s.slice(i,j);i=j;continue;}
    if(ch==='r'||ch==='R'){
      const nq=s[i+1];
      if(nq==="'"||nq==='"'){
        if(s.startsWith(nq.repeat(3),i+1)){const end=s.indexOf(nq.repeat(3),i+4);const j=end<0?s.length:end+3;out+=s.slice(i,j);i=j;continue;}
        const end=s.indexOf(nq,i+2);const j=end<0?s.length:end+1;out+=s.slice(i,j);i=j;continue;
      }
    }
    if(ch==="'"||ch==='"'){
      if(s.startsWith(ch.repeat(3),i)){const end=s.indexOf(ch.repeat(3),i+3);const j=end<0?s.length:end+3;out+=s.slice(i,j);i=j;continue;}
      let j=i+1;let seg=ch;
      while(j<s.length){const c=s[j];if(c==='\\'){seg+=s.slice(j,j+2);j+=2;continue;}if(c===ch){seg+=c;j+=1;break;}if(c==='\n'){seg+=c;j+=1;break;}seg+=c;j+=1;}
      out+=seg;i=j;continue;
    }
    if(ch==='“'||ch==='”'){
      let j=i+1;let seg='"';
      while(j<s.length){const c=s[j];if(c==='\\'){seg+=s.slice(j,j+2);j+=2;continue;}if(c==='”'||c==='“'||c==='"'){seg+='"';j+=1;break;}if(c==='\n'){seg+='\n';j+=1;break;}seg+=c;j+=1;}
      out+=seg;i=j;continue;
    }
    if(ch==='‘'||ch==='’'){
      let j=i+1;let seg=String.fromCharCode(39);
      while(j<s.length){const c=s[j];if(c==='\\'){seg+=s.slice(j,j+2);j+=2;continue;}if(c==='’'||c==='‘'||c===String.fromCharCode(39)){seg+=String.fromCharCode(39);j+=1;break;}if(c==='\n'){seg+='\n';j+=1;break;}seg+=c;j+=1;}
      out+=seg;i=j;continue;
    }
    out+=ch;i+=1;
  }
  return out;
}

function main() {
  const payload = readPayload();
  const jobId = process.env.JOB_ID || payload.jobId || 'unknown';
  const appName = payload.appName || 'Web2Apk';
  const targetUrl = payload.url || 'https://google.com';

  log(`job ${jobId}`);

  if (payload.zipAssetUrl) {
    downloadZipProject(payload.zipAssetUrl);
  } else {
    prepareFromTemplate(appName, targetUrl);
  }

  /*
   * ICON KUSTOM: bot mengunggah icon user sebagai release asset dan mengirim
   * URL-nya di payload.iconAssetUrl. Di sini icon itu dipasang ke SEMUA folder
   * mipmap (48/72/96/144/192 px) -- perilaku yang sama dengan worker VPS.
   */
  try { applyLauncherIconFromAssets(); } catch (e) { log('ikon dari assets gagal (build tetap jalan): ' + e.message); }
  if (payload.iconAssetUrl) {
    try {
      applyIcon(downloadIcon(payload.iconAssetUrl));
    } catch (error) {
      log(`icon kustom GAGAL dipasang (build tetap jalan): ${error.message}`);
    }
  } else if (payload.customIconUrl) {
    log(`CATATAN: customIconUrl diberikan (${payload.customIconUrl}) tanpa iconAssetUrl — icon tidak diubah.`);
  }

  writeLocalProperties();
  fixPubHttpConflict();
  fixSmartQuotes();
  normalizeGradlewCRLF();
  restoreGradleWrapperJar();
  fixDesugarVersions();
  fixDesugaringDsl();
  fixAgpUntukFlutterBaru();
  fixMissingPackages();
  fixCompileSdk36();
  fixDeprecatedGradleProps();
  fixCorruptIcons();

  const kind = fs.existsSync(path.join(PROJECT_DIR, 'pubspec.yaml')) ? 'flutter'
    : fs.existsSync(path.join(PROJECT_DIR, 'gradlew')) ? 'android'
      : 'tidak dikenal';
  log(`jenis project terdeteksi: ${kind}`);
}

main();
