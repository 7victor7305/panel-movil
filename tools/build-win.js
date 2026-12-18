// Fabrica la app de Windows:
//   1. Junta todo el código del servidor en un solo archivo (esbuild).
//   2. Lo mete dentro de una copia de Node.js con el icono y la versión de Panel Móvil
//      (Single Executable Application): el usuario no necesita instalar Node.js.
//   3. Le quita la ventana negra de consola (la app vive en la bandeja del sistema).
//   4. Copia al lado la web del móvil, la ventana del ordenador, los ayudantes de PowerShell
//      y la app de Android (dist/PanelMovil-<versión>.apk, si se ha fabricado antes con "npm run build:apk").
//   5. Si está Inno Setup, crea el instalador dist\PanelMovil-Setup-<versión>.exe
// Uso: npm run build:win
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const BUILD = path.join(DIST, 'build');
const APP = path.join(DIST, 'app');
const { version } = require('../package.json');
const EXE = path.join(APP, 'PanelMovil.exe');

const step = (t) => console.log(`\n▸ ${t}`);
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT });

const [major] = process.versions.node.split('.').map(Number);
if (major < 25) throw new Error(`Hace falta Node.js 25 o más nuevo para crear el .exe (tienes ${process.version}).`);

step('Limpiando dist/ (sin tocar el APK de Android)');
for (const d of [BUILD, APP]) fs.rmSync(d, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });
fs.mkdirSync(APP, { recursive: true });

step('Juntando el código del servidor');
run(process.execPath, [require.resolve('esbuild/bin/esbuild'), 'server.js', '--bundle', '--platform=node',
  '--format=cjs', `--outfile=${path.join(BUILD, 'server.cjs')}`,
  '--external:bufferutil', '--external:utf-8-validate', '--log-level=warning']);

step('Preparando Node.js con el icono y la versión de Panel Móvil');
const base = path.join(BUILD, 'node-base.exe');
fs.copyFileSync(process.execPath, base);
const v4 = `${version}.0`;
run(path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'), [base,
  '--set-icon', path.join(ROOT, 'icon.ico'),
  '--set-file-version', v4, '--set-product-version', v4,
  '--set-version-string', 'ProductName', 'Panel Móvil',
  '--set-version-string', 'FileDescription', 'Panel Móvil',
  '--set-version-string', 'CompanyName', 'Panel Móvil',
  '--set-version-string', 'OriginalFilename', 'PanelMovil.exe',
  '--set-version-string', 'InternalName', 'PanelMovil',
  '--set-version-string', 'LegalCopyright', 'Licencia MIT',
]);

step('Creando PanelMovil.exe');
const seaConfig = path.join(BUILD, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({
  main: path.join(BUILD, 'server.cjs'),
  output: EXE,
  executable: base,
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  useSnapshot: false,
}, null, 2));
run(process.execPath, ['--build-sea', seaConfig]);

step('Quitando la ventana de consola');
{
  // Cabecera PE: el campo "Subsystem" pasa de 3 (consola) a 2 (ventana).
  const fd = fs.openSync(EXE, 'r+');
  const b = Buffer.alloc(4);
  fs.readSync(fd, b, 0, 4, 0x3c);
  const pe = b.readUInt32LE(0);
  const sub = pe + 24 + 68;
  const s = Buffer.alloc(2);
  fs.readSync(fd, s, 0, 2, sub);
  if (s.readUInt16LE(0) !== 3) throw new Error('El .exe no tiene el formato esperado.');
  s.writeUInt16LE(2, 0);
  fs.writeSync(fd, s, 0, 2, sub);
  fs.closeSync(fd);
}

step('Copiando la web del móvil, la ventana del ordenador y los ayudantes');
fs.cpSync(path.join(ROOT, 'public'), path.join(APP, 'public'), { recursive: true });
fs.cpSync(path.join(ROOT, 'pc'), path.join(APP, 'pc'), { recursive: true });
fs.mkdirSync(path.join(APP, 'lib'));
for (const f of ['media-helper.ps1', 'tray.ps1', 'dialog.ps1', 'screen-helper.ps1', 'rutinas-helper.ps1', 'input-helper.ps1']) fs.copyFileSync(path.join(ROOT, 'lib', f), path.join(APP, 'lib', f));
fs.copyFileSync(path.join(ROOT, 'icon.ico'), path.join(APP, 'icon.ico'));
// La app de Android va dentro: el ordenador la reparte a los móviles desde "Vincular móvil"
const apk = path.join(DIST, `PanelMovil-${version}.apk`);
if (fs.existsSync(apk)) fs.copyFileSync(apk, path.join(APP, 'PanelMovil.apk'));
else console.log(`  (Sin ${path.basename(apk)}: el instalador irá sin la app de Android. Haz antes "npm run build:apk")`);
if (fs.existsSync(path.join(ROOT, 'LICENSE'))) fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(APP, 'LICENSE.txt'));

step('Creando el instalador');
const iscc = [
  process.env.ISCC,
  path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.ProgramFiles || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
].find((p) => p && fs.existsSync(p));
if (!iscc) {
  console.log('  (No encuentro Inno Setup 6: queda la app sin instalador en dist\\app)');
} else {
  run(iscc, ['/Q', `/DAppVersion=${version}`, `/DSourceDir=${APP}`, `/O${DIST}`, path.join(ROOT, 'installer', 'PanelMovil.iss')]);
  console.log(`\n✔ Listo: dist\\PanelMovil-Setup-${version}.exe`);
}
