// Dónde está la app y dónde se guardan los datos de ESTE ordenador (móviles emparejados y accesos rápidos).
// - En desarrollo (node server.js): todo junto, en la carpeta del proyecto.
// - Instalada (.exe): los archivos de la app junto al .exe y los datos en %APPDATA%\Panel Movil,
//   para que sobrevivan a las actualizaciones y a la desinstalación.
// DATA_DIR permite hacer pruebas sin tocar los datos de verdad.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

let PACKAGED = false;
try { PACKAGED = require('node:sea').isSea(); } catch { /* Node sin SEA: nunca empaquetado */ }

const APP_DIR = PACKAGED ? path.dirname(process.execPath) : path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR
  || (PACKAGED ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Panel Movil') : APP_DIR);
fs.mkdirSync(DATA_DIR, { recursive: true });

// Nombre con el que los móviles ven este ordenador. La versión de pruebas (INICIAR.bat) es "otro ordenador"
// para ellos (otros datos, otro identificador): se marca para no confundirla con la instalada.
const PC_NAME = os.hostname() + (PACKAGED ? '' : ' (pruebas)');

module.exports = { PACKAGED, APP_DIR, DATA_DIR, PC_NAME };
