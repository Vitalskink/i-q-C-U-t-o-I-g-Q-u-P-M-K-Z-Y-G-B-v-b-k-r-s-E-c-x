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
 * Writes g/g/fnf/mods/hosted.json (the file list) and
 * g/g/fnf/mods/manifest.json (the mod cards shown by the menu).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const MODS_DIR = path.join(ROOT, 'g', 'g', 'fnf', 'mods');
const HOSTED_JSON = path.join(MODS_DIR, 'hosted.json');
const MANIFEST_JSON = path.join(MODS_DIR, 'manifest.json');

const MOD_SKIP = new Set(['__MACOSX', '.git', 'node_modules', '.DS_Store']);

/* Mods kept on disk but hidden from the Gams listing/menu. Their files are
   never touched; delete the folder name from this set to list it again. */
const MOD_EXCLUDE = new Set(['IndieCross']);

const BETA_FILE = path.join(MODS_DIR, 'beta.txt');

/* The blue "Beta" badge comes from mods/beta.txt, one mod folder per line.
   Blank lines and lines starting with # are ignored, so the list can be
   edited by hand without touching any mod's metadata. */
function readBetaList() {
  const set = new Set();
  let text = '';
  try { text = fs.readFileSync(BETA_FILE, 'utf8'); } catch { return set; }
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((line) => {
    line = line.trim();
    if (!line || line.startsWith('#')) return;
    set.add(line);
  });
  return set;
}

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
    if (MOD_EXCLUDE.has(name)) return false;
    return isModFolder(path.join(MODS_DIR, name));
  }).sort();
}
folders = folders.filter((name) => !MOD_EXCLUDE.has(name));
if (!folders.length) {
  console.error('no mod folders found in ' + MODS_DIR);
  process.exit(1);
}

const hosted = { version: 2, mods: {} };
const manifestMods = [];
const fingerprint = crypto.createHash('sha1');
const betaSet = readBetaList();

for (const folder of folders) {
  const full = path.join(MODS_DIR, folder);
  if (!isModFolder(full)) {
    console.error('not a mod folder:', folder);
    process.exit(1);
  }

  const files = [];
  collect(full, 'mods/' + folder, files);
  files.sort((a, b) => a.path.localeCompare(b.path));
  const bytes = files.reduce((sum, f) => sum + f.size, 0);

  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(path.join(full, '_polymod_meta.json'), 'utf8'));
  } catch { /* keep the defaults below */ }

  const title = String(meta.title || folder);
  hosted.mods[folder] = { title, bytes, files };
  fingerprint.update(folder + '\n');
  for (const file of files) fingerprint.update(file.path + '\0' + file.size + '\n');
  manifestMods.push({
    folder,
    title,
    author: String(meta.author || ''),
    description: String(meta.description || ''),
    apiVersion: String(meta.api_version || ''),
    modVersion: String(meta.mod_version || ''),
    license: String(meta.license || ''),
    beta: betaSet.has(folder),
    hasIcon: fs.existsSync(path.join(full, '_polymod_icon.png')),
    bytes,
    files: files.length
  });

  console.log(folder);
  console.log('  files ' + files.length);
  console.log('  bytes ' + (bytes / 1048576).toFixed(1) + ' MB');
}

const generatedAt = new Date().toISOString();

for (const name of betaSet) {
  if (!folders.includes(name)) {
    console.warn('beta.txt lists a mod folder that is not in this build: ' + name);
  }
}

/* Changes whenever a mod file changes. Saved offline copies carry this value,
   so a rebuilt game can tell an old zip from a current one. */
hosted.contentHash = fingerprint.digest('hex');
hosted.generatedAt = generatedAt;
fs.writeFileSync(HOSTED_JSON, JSON.stringify(hosted, null, 2) + '\n');

const manifest = { version: 1, generatedAt, mods: manifestMods };
fs.writeFileSync(MANIFEST_JSON, JSON.stringify(manifest, null, 2) + '\n');

console.log('\nwrote ' + path.relative(ROOT, HOSTED_JSON));
console.log('wrote ' + path.relative(ROOT, MANIFEST_JSON));
