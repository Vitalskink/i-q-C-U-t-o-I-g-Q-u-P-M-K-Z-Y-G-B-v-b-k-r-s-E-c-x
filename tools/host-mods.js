'use strict';
/*
 * Index a mod so the game can rebuild its mods.zip in the browser.
 *
 *   node tools/host-mods.js                     (every mod folder)
 *   node tools/host-mods.js "Pico mix expansion + Icons"
 *
 * The engine only understands a mods.zip, so the menu/bridge lists the mod's
 * individual files here and fetches them on demand, then assembles the same
 * stored zip the server used to build. Nothing is duplicated: the files
 * listed are the mod files already in the repo.
 *
 * Writes g/g/fnf/mods/hosted.json.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MODS_DIR = path.join(ROOT, 'g', 'g', 'fnf', 'mods');
const HOSTED_JSON = path.join(MODS_DIR, 'hosted.json');

const MOD_SKIP = new Set(['__MACOSX', '.git', 'node_modules', '.DS_Store']);

function collect(dir, rel, out) {
  for (const name of fs.readdirSync(dir)) {
    if (MOD_SKIP.has(name)) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) collect(full, rel + '/' + name, out);
    else out.push({ path: rel + '/' + name, size: st.size });
  }
}

function isModFolder(full) {
  try {
    return fs.statSync(full).isDirectory() &&
      fs.existsSync(path.join(full, '_polymod_meta.json'));
  } catch { return false; }
}

/* ---- main ------------------------------------------------------------ */
let folders = process.argv.slice(2);
if (!folders.length) {
  folders = fs.readdirSync(MODS_DIR).filter((name) => {
    if (name.startsWith('.')) return false;
    return isModFolder(path.join(MODS_DIR, name));
  }).sort();
}
if (!folders.length) {
  console.error('no mod folders found in ' + MODS_DIR);
  process.exit(1);
}

const hosted = { version: 2, mods: {} };

for (const folder of folders) {
  const full = path.join(MODS_DIR, folder);
  if (!isModFolder(full)) {
    console.error('not a mod folder:', folder);
    process.exit(1);
  }

  const files = [];
  collect(full, 'mods/' + folder, files);
  const bytes = files.reduce((sum, f) => sum + f.size, 0);

  hosted.mods[folder] = { title: folder, bytes, files };

  console.log(folder);
  console.log('  files ' + files.length);
  console.log('  bytes ' + (bytes / 1048576).toFixed(1) + ' MB');
}

hosted.generatedAt = new Date().toISOString();
fs.writeFileSync(HOSTED_JSON, JSON.stringify(hosted, null, 2) + '\n');
console.log('\nwrote ' + path.relative(ROOT, HOSTED_JSON));
