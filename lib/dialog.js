// Selector de Windows ("Examinar…") para la ventana del ordenador. Solo devuelve la ruta elegida: no toca nada.
// La ventana la dibuja un ayudante de PowerShell (dialog.ps1); el tipo viaja en una variable de entorno.
'use strict';
const { execFile } = require('child_process');
const path = require('path');
const { APP_DIR } = require('./paths');

let open = false; // un solo selector a la vez

// Devuelve la ruta elegida, '' si se cancela, o null si ya hay un selector abierto.
function pick(kind) {
  if (!['folder', 'program', 'file'].includes(kind)) return Promise.reject(new Error('Tipo no válido.'));
  if (open) return Promise.resolve(null);
  open = true;
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', path.join(APP_DIR, 'lib', 'dialog.ps1')],
      { windowsHide: true, timeout: 10 * 60 * 1000, encoding: 'utf8', env: { ...process.env, PANEL_PICK: kind } },
      (err, stdout) => {
        open = false;
        if (err) reject(err);
        else resolve(String(stdout).replace(/^\uFEFF/, '').trim());
      }
    );
  });
}

module.exports = { pick };
