// Accesos rápidos: se guardan en shortcuts.json (en el portátil), se validan y se abren.
// SEGURIDAD: aquí solo hay lectura y "abrir". No existe ninguna operación de borrar ni modificar archivos.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const system = require('./system');
const { PROGRAM_EXT, BLOCKED_FILE_EXT } = require('./browse');

const FILE = path.join(require('./paths').DATA_DIR, 'shortcuts.json');
const MAX_ITEMS = 60;
const TYPES = ['folder', 'program', 'url', 'file', 'rutina']; // 'rutina': su target es el id de una rutina (lib/rutinas.js)
const ICONS = ['folder', 'download', 'file', 'book', 'image', 'video', 'music', 'game', 'globe', 'app', 'mail', 'chat',
  'code', 'calendar', 'camera', 'cloud', 'star', 'home', 'bolt', 'sparkle', 'monitor'];
const COLORS = ['coral', 'cielo', 'sol', 'menta', 'lila', 'rosa'];
const DEFAULT_ICON = { folder: 'folder', program: 'app', url: 'globe', file: 'file', rutina: 'bolt' };
// Las rutinas viven en lib/rutinas.js (que usa este archivo): server.js nos dice cómo preguntar por ellas
let rutinas = { exists: () => false, steps: () => 0 };
const ABS = /^[A-Za-z]:\\/;
const APP_PREFIX = 'shell:AppsFolder\\';

function fail(msg) { const e = new Error(msg); e.userMessage = true; throw e; }

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') fail('Acceso no válido.');
  const id = String(raw.id || '');
  if (!/^[a-z0-9]{4,40}$/.test(id)) fail('Identificador no válido.');
  const name = String(raw.name || '').trim().replace(/\s+/g, ' ');
  if (!name) fail('Ponle un nombre al acceso.');
  if (name.length > 30) fail('El nombre es demasiado largo (máximo 30 letras).');
  const type = raw.type;
  if (!TYPES.includes(type)) fail('Tipo de acceso no válido.');
  const icon = ICONS.includes(raw.icon) ? raw.icon : DEFAULT_ICON[type];
  const color = COLORS.includes(raw.color) ? raw.color : 'cielo';

  let target = String(raw.target || '').trim();
  if (!target) fail('Falta elegir qué se abre.');
  if (target.length > 2000 || target.includes('\0')) fail('La dirección no es válida.');

  if (type === 'rutina') {
    if (!/^[a-z0-9]{4,40}$/.test(target)) fail('Esa rutina no es válida.');
  } else if (type === 'url') {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) target = 'https://' + target;
    let u;
    try { u = new URL(target); } catch { fail('Esa página web no es válida.'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') fail('Solo se pueden abrir páginas que empiecen por http o https.');
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') fail('Esa página web no es válida.');
    target = u.href;
  } else if (type === 'program' && target.toLowerCase().startsWith(APP_PREFIX.toLowerCase())) {
    const rest = target.slice(APP_PREFIX.length);
    if (!rest || /["<>|*?\r\n]/.test(rest)) fail('Esa aplicación no es válida.');
    target = APP_PREFIX + rest;
  } else {
    if (!ABS.test(target)) fail('La ruta debe empezar por una unidad, por ejemplo C:\\');
    target = path.win32.normalize(target);
    const ext = path.win32.extname(target).toLowerCase();
    if (type === 'program' && !PROGRAM_EXT.has(ext)) fail('Un programa debe ser .exe, .lnk, .bat o .cmd.');
    if (type === 'file' && BLOCKED_FILE_EXT.has(ext)) {
      fail('Por seguridad, los programas y scripts se añaden como "Programa", no como "Archivo".');
    }
  }
  return { id, name, type, target, icon, color };
}

function validateList(list) {
  if (!Array.isArray(list)) fail('Lista no válida.');
  if (list.length > MAX_ITEMS) fail(`Máximo ${MAX_ITEMS} accesos.`);
  const seen = new Set();
  return list.map((raw) => {
    const it = normalizeItem(raw);
    if (seen.has(it.id)) fail('Hay accesos repetidos.');
    if (it.type === 'rutina' && !rutinas.exists(it.target)) fail('Esa rutina ya no existe. Las rutinas se crean en el ordenador.');
    seen.add(it.id);
    return it;
  });
}

function load() {
  let data;
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; }
  const out = [];
  for (const raw of Array.isArray(data.items) ? data.items : []) {
    try { out.push(normalizeItem(raw)); } catch { /* se ignora el que esté dañado */ }
  }
  return out;
}

function save(items) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 2));
  fs.renameSync(tmp, FILE); // escritura segura: no queda a medias si se corta la luz
}

// ¿Sigue existiendo lo que abre este botón? Devuelve un mensaje de problema o null.
async function problemOf(item) {
  if (item.type === 'url') return null;
  if (item.type === 'rutina') return rutinas.exists(item.target) ? null : 'Esa rutina ya no existe.';
  if (item.target.startsWith(APP_PREFIX)) {
    const apps = system.cachedApps;
    if (!apps) return null;
    const id = item.target.slice(APP_PREFIX.length).toLowerCase();
    return apps.some((a) => a.id.toLowerCase() === id) ? null : 'Esa aplicación ya no está instalada.';
  }
  let st;
  try { st = await fs.promises.stat(item.target); } catch {
    return item.type === 'folder' ? `La carpeta ya no existe: ${item.target}`
      : item.type === 'program' ? `El programa ya no existe: ${item.target}`
      : `El archivo ya no existe: ${item.target}`;
  }
  if (item.type === 'folder' && !st.isDirectory()) return `Esa ruta ya no es una carpeta: ${item.target}`;
  if (item.type !== 'folder' && !st.isFile()) return `Esa ruta ya no es un archivo: ${item.target}`;
  return null;
}

async function listWithStatus() {
  const items = load() || [];
  return Promise.all(items.map(async (it) => {
    const problem = await problemOf(it);
    const extra = it.type === 'rutina' ? { steps: rutinas.steps(it.target) } : {}; // para la marca «▸ 4 pasos»
    return problem ? { ...it, ...extra, problem } : { ...it, ...extra };
  }));
}

// Abre el acceso. El destino sale SIEMPRE de lo guardado en el portátil, nunca de lo que mande el móvil.
async function open(id) {
  const item = (load() || []).find((i) => i.id === id);
  if (!item) return { ok: false, message: 'Ese acceso ya no existe.' };
  if (item.type === 'rutina') return { ok: false, message: 'Las rutinas se lanzan de otra forma.' }; // las lanza server.js
  const problem = await problemOf(item);
  if (problem) return { ok: false, name: item.name, message: problem, missing: true };

  const useExplorer = item.type === 'folder' || item.target.startsWith(APP_PREFIX);
  const [cmd, args] = useExplorer
    ? ['explorer.exe', [item.target]]
    : ['rundll32.exe', ['url.dll,FileProtocolHandler', item.target]];
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve({ name: item.name, ...r }); } };
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' }); // sin shell: no hay forma de colar comandos
    child.on('error', () => finish({ ok: false, message: 'Windows no ha podido abrirlo.' }));
    child.unref();
    setTimeout(() => finish({ ok: true, message: 'Abierto en el portátil' }), 150);
  });
}

// Primera vez: crea 4 botones de ejemplo.
async function seedIfNeeded() {
  if (fs.existsSync(FILE)) return;
  const id = () => Math.random().toString(36).slice(2, 10);
  const items = [];
  const down = system.placePath('Downloads');
  const docs = system.placePath('Personal');
  if (down) items.push({ id: id(), name: 'Descargas', type: 'folder', target: down, icon: 'download', color: 'cielo' });
  if (docs) items.push({ id: id(), name: 'Documentos', type: 'folder', target: docs, icon: 'book', color: 'sol' });

  const pf = process.env.ProgramFiles, pf86 = process.env['ProgramFiles(x86)'], la = process.env.LOCALAPPDATA;
  const browsers = [
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    la && path.join(la, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  const browser = browsers.find((b) => fs.existsSync(b));
  if (browser) items.push({ id: id(), name: 'Navegador', type: 'program', target: browser, icon: 'globe', color: 'coral' });
  else items.push({ id: id(), name: 'Navegador', type: 'url', target: 'https://www.google.com', icon: 'globe', color: 'coral' });

  let claude = null;
  try { claude = (await system.loadApps()).find((a) => /^claude$/i.test(a.name)); } catch { /* sin lista de apps */ }
  if (claude) items.push({ id: id(), name: 'Claude', type: 'program', target: APP_PREFIX + claude.id, icon: 'sparkle', color: 'lila' });
  else items.push({ id: id(), name: 'Claude', type: 'url', target: 'https://claude.ai', icon: 'sparkle', color: 'lila' });

  save(validateList(items));
}

// Busca un acceso guardado (sin abrirlo)
const find = (id) => (load() || []).find((i) => i.id === id) || null;
// Quita de la cuadrícula los botones de una rutina borrada
function dropRutina(rid) {
  const items = load() || [];
  const left = items.filter((i) => !(i.type === 'rutina' && i.target === rid));
  if (left.length !== items.length) save(left);
}

module.exports = {
  validateList, save, listWithStatus, open, seedIfNeeded, find, dropRutina, load: () => load() || [],
  validateItem: normalizeItem, ICONS, COLORS,
  setRutinas: (r) => { rutinas = r; },
};
