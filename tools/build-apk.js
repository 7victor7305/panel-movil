// Fabrica la app de Android:
//   1. Copia la web del móvil (public/) dentro del proyecto Android (Capacitor).
//   2. Compila con Gradle el APK de "release", firmado con la llave de android/keystore.properties
//      (o con las variables PANEL_KEYSTORE_* en GitHub Actions).
//   3. Lo deja en dist\PanelMovil-<versión>.apk
// Uso: npm run build:apk
// Hace falta: Java (JDK 21 o más nuevo) y el Android SDK (ANDROID_HOME, o D:\Android\Sdk, o el sitio normal).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ANDROID = path.join(ROOT, 'android');
const DIST = path.join(ROOT, 'dist');
const { version } = require('../package.json');
const WIN = process.platform === 'win32';

const step = (t) => console.log(`\n▸ ${t}`);
const firstDir = (list) => list.find((d) => d && fs.existsSync(d));

// Android SDK
const sdk = firstDir([process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, 'D:/Android/Sdk',
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')]);
if (!sdk) throw new Error('No encuentro el Android SDK. Indica dónde está con la variable ANDROID_HOME.');

// Java: el de JAVA_HOME o el más nuevo de los habituales en Windows
let java = process.env.JAVA_HOME;
if (!java && WIN) {
  const found = [];
  for (const base of ['C:/Program Files/Java', 'C:/Program Files/Eclipse Adoptium', 'C:/Program Files/Microsoft']) {
    if (!fs.existsSync(base)) continue;
    for (const d of fs.readdirSync(base)) {
      const m = /^jdk-?(\d+)/.exec(d);
      if (m && +m[1] >= 21) found.push({ v: +m[1], dir: path.join(base, d) });
    }
  }
  found.sort((a, b) => b.v - a.v);
  java = found[0] && found[0].dir;
}
if (!java && WIN) throw new Error('No encuentro Java (JDK 21 o más nuevo). Indica dónde está con la variable JAVA_HOME.');

const env = { ...process.env, ANDROID_HOME: sdk, ...(java ? { JAVA_HOME: java } : {}) };
// Los .bat de Windows se lanzan a través de cmd.exe
const run = (cmd, args, cwd) => (WIN && cmd.endsWith('.bat')
  ? execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', cmd, ...args], { stdio: 'inherit', cwd, env })
  : execFileSync(cmd, args, { stdio: 'inherit', cwd, env }));

step('Copiando la web del móvil al proyecto Android');
run(process.execPath, [require.resolve('@capacitor/cli/bin/capacitor'), 'sync', 'android'], ROOT);

step(`Compilando el APK ${version} (la primera vez tarda varios minutos)`);
// (en Linux, con "sh" por si gradlew ha perdido el permiso de ejecución al pasar por Windows)
if (WIN) run(path.join(ANDROID, 'gradlew.bat'), ['assembleRelease', '--console=plain'], ANDROID);
else run('sh', ['gradlew', 'assembleRelease', '--console=plain'], ANDROID);

const out = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', 'release');
const signed = path.join(out, 'app-release.apk');
const unsigned = path.join(out, 'app-release-unsigned.apk');
fs.mkdirSync(DIST, { recursive: true });
if (fs.existsSync(signed)) {
  const dest = path.join(DIST, `PanelMovil-${version}.apk`);
  fs.copyFileSync(signed, dest);
  console.log(`\n✔ Listo: ${dest} (${(fs.statSync(dest).size / 1048576).toFixed(1)} MB)`);
} else if (fs.existsSync(unsigned)) {
  const dest = path.join(DIST, `PanelMovil-${version}-sin-firmar.apk`);
  fs.copyFileSync(unsigned, dest);
  console.log(`\n⚠ APK SIN FIRMAR (falta android/keystore.properties): ${dest}\n  Android no deja instalarlo así.`);
} else throw new Error('Gradle ha terminado pero no encuentro el APK.');
