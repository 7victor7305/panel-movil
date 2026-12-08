// Cifrar y descifrar con DPAPI de Windows: solo esta cuenta de Windows, en este ordenador, puede descifrarlo.
// Se usa para guardar la sesión de Supabase en DATA_DIR sin dejarla legible en el disco.
// El texto viaja por la entrada estándar (en base64), nunca en la línea de órdenes.
'use strict';
const { execFile } = require('child_process');

const SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Security',
  '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
  '$s = [Security.Cryptography.DataProtectionScope]::CurrentUser',
  '$out = if ($env:PANEL_DPAPI -eq "protect") { [Security.Cryptography.ProtectedData]::Protect($in, $null, $s) }',
  '       else { [Security.Cryptography.ProtectedData]::Unprotect($in, $null, $s) }',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('\n');

function run(mode, base64) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, timeout: 30 * 1000, encoding: 'utf8', env: { ...process.env, PANEL_DPAPI: mode } },
      (err, stdout) => {
        const out = String(stdout || '').trim();
        if (err || !/^[A-Za-z0-9+/=]+$/.test(out)) reject(new Error('DPAPI no ha funcionado'));
        else resolve(out);
      }
    );
    child.stdin.end(base64);
  });
}

// Texto → base64 cifrado
async function protect(text) {
  return run('protect', Buffer.from(String(text), 'utf8').toString('base64'));
}

// base64 cifrado → texto (falla si lo cifró otro usuario u otro ordenador)
async function unprotect(blob) {
  return Buffer.from(await run('unprotect', String(blob)), 'base64').toString('utf8');
}

module.exports = { protect, unprotect };
