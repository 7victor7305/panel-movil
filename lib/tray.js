// Icono en la bandeja del sistema y opción "Arrancar con Windows".
// El icono lo dibuja un pequeño ayudante de PowerShell (tray.ps1), igual que el de la música.
'use strict';
const { spawn, execFile } = require('child_process');
const path = require('path');
const { PACKAGED, APP_DIR } = require('./paths');

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'PanelMovil';

function reg(args) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

// Solo tiene sentido en la app instalada: en desarrollo no hay un .exe que arrancar.
async function autostartEnabled() {
  if (!PACKAGED) return false;
  const out = await reg(['query', RUN_KEY, '/v', RUN_NAME]);
  return !!out && out.toLowerCase().includes(process.execPath.toLowerCase());
}

async function setAutostart(on) {
  if (!PACKAGED) return;
  if (on) await reg(['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', `"${process.execPath}" --background`, '/f']);
  else await reg(['delete', RUN_KEY, '/v', RUN_NAME, '/f']);
}

let trayProc = null, watching = [];
function tell(line) { try { if (trayProc) trayProc.stdin.write(line + '\n'); } catch { /* sin bandeja */ } }

// Móviles que están viendo la pantalla: el icono lo dice y ofrece «Cortar»
function setWatching(names) {
  watching = names;
  // en base64: así las tildes de los nombres llegan bien a PowerShell
  tell(names.length ? 'watch ' + Buffer.from(names.join(', '), 'utf8').toString('base64') : 'watch-end');
}

// Móvil que está CONTROLANDO el ordenador (o null): el icono lo dice y ofrece «Cortar»
let controlling = null;
function setControlling(name) {
  controlling = name;
  tell(name ? 'control ' + Buffer.from(name, 'utf8').toString('base64') : 'control-end');
}

// handlers: { open(), quit(), cut() }
async function start(handlers, { hello = false } = {}) {
  if (process.env.NO_TRAY) return;
  let quitting = false, restarts = 0;

  async function launch(showHello) {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA',
      '-File', path.join(APP_DIR, 'lib', 'tray.ps1'),
      '-Icon', path.join(APP_DIR, 'icon.ico'),
      '-ParentPid', String(process.pid),
      '-Autostart', (await autostartEnabled()) ? '1' : '0',
      '-CanAutostart', PACKAGED ? '1' : '0',
      '-Hello', showHello ? '1' : '0'];
    const p = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    trayProc = p;
    p.stdin.on('error', () => {});
    if (watching.length) setTimeout(() => setWatching(watching), 1500);
    if (controlling) setTimeout(() => setControlling(controlling), 1600);
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === 'open') handlers.open();
        else if (line === 'quit') { quitting = true; handlers.quit(); }
        else if (line.startsWith('autostart ')) setAutostart(line.endsWith('1'));
        else if (line === 'cut' && handlers.cut) handlers.cut();
      }
    });
    p.on('error', () => {});
    // Si el ayudante se cae, se vuelve a poner (pocas veces, para no entrar en bucle)
    p.on('exit', () => { if (!quitting && restarts++ < 3) setTimeout(() => launch(false), 2000); });
  }
  launch(hello);
}

module.exports = { start, autostartEnabled, setAutostart, setWatching, setControlling };
