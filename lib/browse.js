// Navegar por las carpetas del portátil. SOLO LECTURA: lista nombres, nunca modifica nada.
'use strict';
const fs = require('fs');
const path = require('path');
const system = require('./system');

const PROGRAM_EXT = new Set(['.exe', '.lnk', '.bat', '.cmd']);
const BLOCKED_FILE_EXT = new Set([
  '.exe', '.bat', '.cmd', '.com', '.scr', '.msi', '.msp', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe',
  '.js', '.jse', '.wsf', '.wsh', '.hta', '.cpl', '.jar', '.reg', '.dll', '.sys', '.pif',
]);
const ABS = /^[A-Za-z]:\\/;
const MAX_ENTRIES = 600;

function friendlyError(err) {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return 'Esa carpeta ya no existe.';
  if (err.code === 'EPERM' || err.code === 'EACCES') return 'Windows no deja entrar en esta carpeta.';
  return 'No se ha podido leer esta carpeta.';
}

function sortEntries(a, b) {
  if (a.dir !== b.dir) return a.dir ? -1 : 1;
  return a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' });
}

async function browse(reqPath, filter) {
  const mode = ['dirs', 'program', 'file'].includes(filter) ? filter : 'dirs';
  const p = typeof reqPath === 'string' ? reqPath : '';

  // Inicio: sitios habituales y discos
  if (p === '') {
    const entries = [];
    if (mode === 'program') {
      entries.push({ name: 'Aplicaciones instaladas', path: 'apps:', dir: true, icon: 'app' });
      const pd = process.env.ProgramData && path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
      const ad = process.env.APPDATA && path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
      if (pd && fs.existsSync(pd)) entries.push({ name: 'Menú Inicio (todos)', path: pd, dir: true, icon: 'place' });
      if (ad && fs.existsSync(ad)) entries.push({ name: 'Menú Inicio (mío)', path: ad, dir: true, icon: 'place' });
    }
    for (const pl of system.places) entries.push({ name: pl.name, path: pl.path, dir: true, icon: 'place' });
    for (const d of system.drives) entries.push({ name: `Disco ${d.replace('\\', '')}`, path: d, dir: true, icon: 'drive' });
    return { path: '', title: 'Este portátil', parent: null, entries, truncated: false };
  }

  // Aplicaciones instaladas (incluye las de la tienda de Windows)
  if (p === 'apps:') {
    let apps;
    try { apps = await system.loadApps(); } catch { throw new Error('No se ha podido leer la lista de aplicaciones.'); }
    const entries = apps.map((a) => ({ name: a.name, path: 'shell:AppsFolder\\' + a.id, dir: false, icon: 'app' }));
    return { path: 'apps:', title: 'Aplicaciones instaladas', parent: '', entries, truncated: false };
  }

  if (p.length > 1000 || p.includes('\0') || !ABS.test(p)) throw new Error('Esa ruta no es válida.');
  const dir = path.win32.normalize(p);

  let dirents;
  try {
    dirents = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    throw new Error(friendlyError(err));
  }

  const entries = [];
  for (const d of dirents) {
    if (d.name.startsWith('$') || d.isSymbolicLink()) continue;
    const full = path.win32.join(dir, d.name);
    if (d.isDirectory()) {
      entries.push({ name: d.name, path: full, dir: true, icon: 'place' });
    } else if (d.isFile() && mode !== 'dirs') {
      const ext = path.win32.extname(d.name).toLowerCase();
      if (mode === 'program' ? PROGRAM_EXT.has(ext) : !BLOCKED_FILE_EXT.has(ext)) {
        entries.push({ name: d.name, path: full, dir: false, icon: mode === 'program' ? 'app' : 'file' });
      }
    }
  }
  entries.sort(sortEntries);
  const truncated = entries.length > MAX_ENTRIES;
  const parentDir = path.win32.dirname(dir);
  return {
    path: dir,
    title: path.win32.basename(dir) || dir,
    parent: parentDir === dir ? '' : parentDir, // desde la raíz de un disco se vuelve al inicio
    entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries,
    truncated,
  };
}

module.exports = { browse, PROGRAM_EXT, BLOCKED_FILE_EXT };
