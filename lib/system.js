// Información del portátil (solo lectura): carpetas conocidas, discos y aplicaciones instaladas.
'use strict';
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const PS_PREFIX = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";';

function ps(script, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', PS_PREFIX + script],
      { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' },
      (err, stdout) => (err ? reject(err) : resolve(stdout.toString('utf8').replace(/^\uFEFF/, '')))
    );
  });
}

const PLACE_LABELS = {
  Desktop: 'Escritorio',
  Downloads: 'Descargas',
  Personal: 'Documentos',
  'My Pictures': 'Imágenes',
  'My Music': 'Música',
  'My Video': 'Vídeos',
};

const state = { places: [], drives: [], apps: null, appsAt: 0, byKey: {} };

async function init() {
  let places = {};
  let drives = [];
  try {
    const out = await ps(
      "$sh=New-Object -ComObject Shell.Application;$p=@{};" +
      "foreach($k in 'Downloads','Desktop','Personal','My Pictures','My Music','My Video'){try{$p[$k]=$sh.NameSpace(\"shell:$k\").Self.Path}catch{}};" +
      "@{places=$p;drives=@((Get-PSDrive -PSProvider FileSystem).Root)}|ConvertTo-Json -Compress"
    );
    const j = JSON.parse(out);
    places = j.places || {};
    drives = [].concat(j.drives || []);
  } catch {
    const h = os.homedir();
    places = { Desktop: path.join(h, 'Desktop'), Downloads: path.join(h, 'Downloads'), Personal: path.join(h, 'Documents'),
               'My Pictures': path.join(h, 'Pictures'), 'My Music': path.join(h, 'Music'), 'My Video': path.join(h, 'Videos') };
    drives = ['C:\\'];
  }
  state.byKey = places;
  state.places = Object.keys(PLACE_LABELS)
    .filter((k) => places[k] && fs.existsSync(places[k]))
    .map((k) => ({ name: PLACE_LABELS[k], path: places[k], key: k }));
  state.drives = drives.filter(Boolean);
  loadApps().catch(() => {}); // se calienta en segundo plano
}

async function loadApps(force) {
  if (!force && state.apps && Date.now() - state.appsAt < 5 * 60 * 1000) return state.apps;
  const out = await ps('Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress', 30000);
  let list = JSON.parse(out || '[]');
  if (!Array.isArray(list)) list = [list];
  const seen = new Set();
  state.apps = list
    .filter((a) => a && a.Name && a.AppID)
    .map((a) => ({ name: String(a.Name), id: String(a.AppID) }))
    .filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  state.appsAt = Date.now();
  return state.apps;
}

module.exports = {
  init,
  loadApps,
  get places() { return state.places; },
  get drives() { return state.drives; },
  get cachedApps() { return state.apps; },
  placePath(key) { return state.byKey[key]; },
};
