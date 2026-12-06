'use strict';
/*
 * Publish large mod updates in size-based packets.
 *
 *   node tools/publish.js                 (dry run: show the packet plan)
 *   node tools/publish.js --go            (actually commit + push each packet)
 *   node tools/publish.js --go --limit-mb 300
 *
 * Why: GitHub rejects a single push over 2 GB, and slow links often time out on
 * big pushes. This script separates whole mods into packets that fit the budget,
 * splits a single oversized mod file-by-file, and pushes one packet at a time,
 * moving on to the next only after the previous push succeeds.
 *
 * Safe by design:
 *   - only ADDS/UPDATES files; deleted files are never staged (mods are never
 *     removed from disk or from the site).
 *   - the mod index (hosted.json / manifest.json) is pushed LAST, so the site
 *     never lists a mod whose files are only half uploaded.
 *   - if a push fails, it stops; re-running resumes from whatever is left,
 *     because origin/main has already advanced past the packets that worked.
 *   - the only history change is dropping YOUR unpushed commits and re-making
 *     them as the packets (unpushed work can always be recreated from the
 *     working tree, which is never touched).
 *
 * Auth: this shell is not logged in to GitHub. Run `gh auth login` first, then
 * `node tools/publish.js --go`.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MODS_PREFIX = 'g/g/fnf/mods/';
const INDEX_FILES = new Set([MODS_PREFIX + 'hosted.json', MODS_PREFIX + 'manifest.json']);
const MB = 1048576;

/* ---- args ------------------------------------------------------------- */
const argv = process.argv.slice(2);
const opt = {
  go: argv.includes('--go'),
  noPush: argv.includes('--no-push'),
  limit: 400,
  branch: 'main',
  maxFile: 95,
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--limit-mb') opt.limit = Number(argv[++i]);
  else if (a === '--branch') opt.branch = String(argv[++i]);
  else if (a === '--max-file-mb') opt.maxFile = Number(argv[++i]);
}
if (!Number.isFinite(opt.limit) || opt.limit <= 0) {
  console.error('invalid --limit-mb');
  process.exit(2);
}
const LIMIT = opt.limit * MB;
const MAX_FILE = opt.maxFile * MB;

/* ---- git helpers ------------------------------------------------------ */
function git(args, opts) {
  return execFileSync('git', args, {
    cwd: ROOT,
    stdio: (opts && opts.stdio) || 'pipe',
    env: Object.assign({}, process.env),
    maxBuffer: 256 * MB,
  });
}
function gitText(args) {
  return git(args).toString('utf8');
}
function nulList(buf) {
  return buf.toString('utf8').split('\0').filter(Boolean);
}
function mb(bytes) {
  return (bytes / MB).toFixed(1) + ' MB';
}

const remoteRef = 'origin/' + opt.branch;

/* ---- figure out what is not on the remote yet ------------------------- */
try {
  git(['fetch', 'origin', opt.branch], { stdio: 'inherit' });
} catch (e) {
  console.error('\n[cannot reach origin] `git fetch origin ' + opt.branch + '` failed.');
  console.error('Check your connection, then run this again.');
  process.exit(1);
}

// Never overwrite remote work we do not have: fold origin into HEAD first.
let diverged = false;
try {
  git(['merge-base', '--is-ancestor', remoteRef, 'HEAD']);
} catch (e) {
  diverged = true;
}
if (diverged) {
  if (!opt.go) {
    console.log('\nNote: origin/' + opt.branch + ' has newer commits. --go will merge them first,');
    console.log('then re-make your local changes as packets (remote work is preserved).');
  } else {
    console.log('\norigin/' + opt.branch + ' has newer commits; merging them into your work first ...');
    try {
      git(['merge', '--no-edit', remoteRef], { stdio: 'inherit' });
    } catch (e) {
      console.error('\n[merge needed] Could not merge ' + remoteRef + ' automatically.');
      console.error('Resolve the conflict, then run this again. Nothing was pushed.');
      process.exit(1);
    }
  }
}

const changed = new Set();
for (const p of nulList(git(['diff', '--name-only', '-z', '--diff-filter=ACMR', remoteRef, '--', '.']))) changed.add(p);
for (const p of nulList(git(['ls-files', '-z', '--others', '--exclude-standard', '--', '.']))) changed.add(p);
// Deliberately ignore deleted paths: mods are never removed.

const files = [];
let skippedDeleted = 0;
for (const p of changed) {
  let st;
  try { st = fs.statSync(path.join(ROOT, p)); } catch (e) { skippedDeleted++; continue; }
  if (!st.isFile()) continue;
  files.push({ path: p, size: st.size });
}
files.sort((a, b) => a.path.localeCompare(b.path));

if (!files.length) {
  console.log('Nothing to publish: the site already has every local file.');
  process.exit(0);
}

/* ---- split: core / per-mod / final index ----------------------------- */
const core = [];
const index = [];
const byMod = new Map();
let oversizedFile = null;

for (const f of files) {
  if (INDEX_FILES.has(f.path)) { index.push(f); continue; }
  if (f.path.startsWith(MODS_PREFIX)) {
    const rest = f.path.slice(MODS_PREFIX.length);
    const folder = rest.includes('/') ? rest.slice(0, rest.indexOf('/')) : '(root)';
    if (!byMod.has(folder)) byMod.set(folder, []);
    byMod.get(folder).push(f);
  } else {
    core.push(f);
  }
  if (f.size > MAX_FILE && (!oversizedFile || f.size > oversizedFile.size)) oversizedFile = f;
}

if (oversizedFile) {
  console.error('\n[file too large] ' + oversizedFile.path + ' is ' + mb(oversizedFile.size) +
    '; GitHub rejects files over 100 MB.');
  console.error('Compress/split that file before publishing.');
  process.exit(1);
}

const sum = (arr) => arr.reduce((n, f) => n + f.size, 0);

/* Pack whole mods first (biggest first), then split any mod that alone is
   bigger than one packet. */
const mods = [...byMod.entries()].map(([folder, list]) => ({ folder, list, bytes: sum(list) }))
  .sort((a, b) => b.bytes - a.bytes);

const packets = [];
const addPacket = (label, list) => {
  if (list.length) packets.push({ label, list, bytes: sum(list) });
};

if (core.length) addPacket('engine / site files', core);

const bigMods = [];
for (const m of mods) {
  if (m.bytes > LIMIT) { bigMods.push(m); continue; }
  // first-fit into existing mod packets that still have room
  let placed = false;
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i];
    if (!p.isMods) continue;
    if (p.bytes + m.bytes <= LIMIT) {
      p.list.push(...m.list);
      p.bytes += m.bytes;
      p.label += ', ' + m.folder;
      placed = true;
      break;
    }
  }
  if (!placed) {
    const p = { label: m.folder, list: m.list.slice(), bytes: m.bytes, isMods: true };
    packets.push(p);
  }
}

for (const m of bigMods) {
  console.log('splitting oversized mod: ' + m.folder + ' (' + mb(m.bytes) + ')');
  let chunk = [], chunkBytes = 0, part = 1;
  const parts = [];
  for (const f of m.list) {
    if (chunk.length && chunkBytes + f.size > LIMIT) {
      parts.push({ label: m.folder + ' (part ' + part++ + ')', list: chunk, bytes: chunkBytes });
      chunk = []; chunkBytes = 0;
    }
    chunk.push(f); chunkBytes += f.size;
  }
  if (chunk.length) parts.push({ label: m.folder + ' (part ' + part++ + ')', list: chunk, bytes: chunkBytes });
  for (const p of parts) packets.push(p);
}

// Index goes last so the menu never points at half-uploaded mods.
addPacket('mod index (hosted.json + manifest.json)', index);

/* ---- print the plan --------------------------------------------------- */
console.log('\nPublish plan (' + mb(files.length ? sum(files) : 0) + ' across ' + packets.length + ' packet(s), budget ' + opt.limit + ' MB):');
packets.forEach((p, i) => {
  console.log('  ' + (i + 1) + '. ' + mb(p.bytes).padStart(9) + '  ' + p.list.length + ' file(s)  ' + p.label);
});
if (skippedDeleted) console.log('  (ignored ' + skippedDeleted + ' path(s) that no longer exist locally; nothing is deleted)');

if (!opt.go) {
  console.log('\nDry run only. Re-run with --go to commit and push these packets.');
  process.exit(0);
}

/* ---- real publish ----------------------------------------------------- */
let merging = '';
try { merging = gitText(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).trim(); } catch (e) { merging = ''; }
if (merging) {
  console.error('\nFinish the in-progress merge first.');
  process.exit(1);
}

/* If the packets were already built by a previous run (including the run that
   made them during this session), just push them one by one. */
const aheadList = gitText(['rev-list', '--reverse', remoteRef + '..HEAD']).trim().split(/\s+/).filter(Boolean);
const remoteSha = gitText(['rev-parse', remoteRef]).trim();
let firstParent = '';
if (aheadList.length) { try { firstParent = gitText(['rev-parse', aheadList[0] + '^']).trim(); } catch (e) { firstParent = ''; } }
const aheadSubjects = aheadList.map((sha) => gitText(['log', '-1', '--format=%s', sha]).trim());
const arePackets = aheadList.length > 0 && firstParent === remoteSha &&
  aheadSubjects.every((s) => s.indexOf('Add mods packet ') === 0);
if (arePackets && !opt.noPush) {
  console.log('\nFound ' + aheadList.length + ' ready packet commit(s); pushing them in order:');
  for (let i = 0; i < aheadList.length; i++) {
    console.log('  pushing ' + (i + 1) + '/' + aheadList.length + ': ' + aheadSubjects[i]);
    try {
      git(['push', 'origin', aheadList[i] + ':' + opt.branch], { stdio: 'inherit' });
    } catch (e) {
      console.error('\n[push failed] packet ' + (i + 1) + ' is not on the site yet.');
      console.error('Fix the sign-in/network issue and run this same command again;');
      console.error('packets already pushed are skipped, so it continues where it stopped.');
      process.exit(1);
    }
  }
  console.log('\nDone. Every packet is on the site.');
  process.exit(0);
}

const ahead = Number(gitText(['rev-list', '--count', remoteRef + '..HEAD']).trim() || '0');
if (ahead > 0) {
  console.log('\nUnpushed commit(s) found: ' + ahead + '. Re-making them as size-based packets.');
  console.log('(all file contents stay in your working tree; nothing is deleted)');
  git(['reset', '--soft', remoteRef], { stdio: 'inherit' });
  git(['reset'], { stdio: 'inherit' }); // unstage, keep every file on disk
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gams-publish-'));
function commitAndPush(packet, n, total) {
  const spec = path.join(tmp, 'packet-' + n + '.txt');
  fs.writeFileSync(spec, packet.list.map((f) => f.path).join('\0') + '\0');
  git(['add', '--pathspec-from-file=' + spec, '--pathspec-file-nul'], { stdio: 'inherit' });

  // Nothing staged (already committed)? skip.
  const staged = gitText(['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  if (!staged.length) {
    console.log('  packet ' + n + ': already present, skipping');
    return;
  }

  const title = 'Add mods packet ' + n + '/' + total + ': ' + packet.label;
  git(['commit', '-m', title], { stdio: 'inherit' });
  if (opt.noPush) {
    console.log('  committed packet ' + n + '/' + total + ' (push skipped by --no-push)');
    return;
  }
  console.log('  pushing packet ' + n + '/' + total + ' (' + mb(packet.bytes) + ') ...');
  try {
    git(['push', 'origin', 'HEAD:' + opt.branch], { stdio: 'inherit' });
  } catch (e) {
    console.error('\n[push failed] packet ' + n + ' is committed locally but not on the site.');
    console.error('If it was a login/size/network error, fix it and re-run:');
    console.error('  node tools/publish.js --go');
    console.error('Already-pushed packets are skipped, and the index is still held back.');
    process.exit(1);
  }
  console.log('  packet ' + n + ' pushed.');
}

for (let i = 0; i < packets.length; i++) {
  const p = packets[i];
  const isIndex = p === packets[packets.length - 1] && p.label.startsWith('mod index');
  if (isIndex) {
    console.log('\nrefreshing the mod index before the final packet ...');
    try { execFileSync(process.execPath, [path.join(__dirname, 'host-mods.js')], { cwd: ROOT, stdio: 'inherit' }); }
    catch (e) { console.warn('  (index refresh failed; pushing the existing index)'); }
    // pick up any index bytes that changed during the refresh
    p.list = [];
    for (const name of ['hosted.json', 'manifest.json']) {
      const rel = MODS_PREFIX + name;
      try { p.list.push({ path: rel, size: fs.statSync(path.join(ROOT, rel)).size }); } catch (e) {}
    }
    p.bytes = sum(p.list);
  }
  commitAndPush(p, i + 1, packets.length);
}

console.log(opt.noPush ? '\nDone. Packets are committed locally (not pushed).' : '\nDone. Every packet is on the site.');
