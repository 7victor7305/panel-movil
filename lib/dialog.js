// Selector de Windows ("Examinar…") para la ventana del ordenador. Solo devuelve la ruta elegida: no toca nada.
// El guion es fijo: lo único que cambia es el tipo, que viaja en una variable de entorno.
'use strict';
const { execFile } = require('child_process');

const SCRIPT = [
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
  "Add-Type -AssemblyName System.Windows.Forms",
  "[System.Windows.Forms.Application]::EnableVisualStyles()",
  // Una ventana invisible "siempre encima", para que el selector no quede escondido detrás
  "$owner = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false; Opacity=0; FormBorderStyle='None'; StartPosition='CenterScreen'}",
  "$owner.Show(); $owner.Activate()",
  "if ($env:PANEL_PICK -eq 'folder') {",
  "  $d = New-Object System.Windows.Forms.FolderBrowserDialog",
  "  $d.Description = 'Elige la carpeta que abrirá el acceso'",
  "  $d.ShowNewFolderButton = $false",
  "  if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Write($d.SelectedPath) }",
  "} else {",
  "  $d = New-Object System.Windows.Forms.OpenFileDialog",
  "  $d.DereferenceLinks = $false", // un acceso directo (.lnk) se queda como está
  "  if ($env:PANEL_PICK -eq 'program') {",
  "    $d.Title = 'Elige el programa'",
  "    $d.Filter = 'Programas (*.exe;*.lnk;*.bat;*.cmd)|*.exe;*.lnk;*.bat;*.cmd'",
  "  } else {",
  "    $d.Title = 'Elige el archivo'",
  "    $d.Filter = 'Todos los archivos (*.*)|*.*'",
  "  }",
  "  if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Write($d.FileName) }",
  "}",
  "$owner.Close()",
].join('\n');

let open = false; // un solo selector a la vez

// Devuelve la ruta elegida, '' si se cancela, o null si ya hay un selector abierto.
function pick(kind) {
  if (!['folder', 'program', 'file'].includes(kind)) return Promise.reject(new Error('Tipo no válido.'));
  if (open) return Promise.resolve(null);
  open = true;
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', SCRIPT],
      { windowsHide: true, timeout: 10 * 60 * 1000, encoding: 'utf8', env: { ...process.env, PANEL_PICK: kind } },
      (err, stdout) => {
        open = false;
        if (err) reject(err);
        else resolve(String(stdout).replace(/^﻿/, '').trim());
      }
    );
  });
}

module.exports = { pick, SCRIPT };
