// SPDX-License-Identifier: AGPL-3.0-only
// Build independently from the engine directory. No npm dependencies,
// credentials, parent source files or network calls are required.
import { readFileSync as read, writeFileSync as write, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

process.chdir(import.meta.dirname);
const candidate = process.env.WARMLAVA_ENGINE_DIR;
const out = resolve('../output/slicer');
const root = candidate ? resolve(candidate, '../candidate-slicer') : join(out, 'web');
const web = join(root, 'v1');
const sdk = candidate || 'artifacts';
const pin = JSON.parse(read(candidate ? join(candidate, 'lock.json') : 'lock.json'));
const digest = (data, encoding = 'hex') => createHash('sha256').update(data).digest(encoding);
const sri = data => 'sha256-' + digest(data, 'base64');
const emit = (name, data) => write(join(web, name), data);
const text = name => read('standalone/' + name, 'utf8');
const integrity = name => sri(read(join(web, name)));
const raw = {
  'version.js': candidate ? text('version.js').replace(/Snapmaker Orca [\d.]+/,'Snapmaker Orca ' + pin.version) : text('version.js'),
  'worker.js': text('worker.js'),
  'slic3r.mjs': read(join(sdk, 'slic3r.mjs'), 'utf8'),
  'slic3r.wasm': read(join(sdk, 'slic3r.wasm')),
  'profile.3mf': read('standalone/profile.3mf')
};
assert.equal(digest(raw['profile.3mf']), pin.profile);
assert(raw['version.js'].includes("'Snapmaker Orca " + pin.version + "'"), 'Check version.js');
const releaseOf = files => digest(Object.entries(files).map(([name, data]) => digest(data) + '  ' + name + '\n').join(''));
const release = releaseOf(raw);
// The file exchange keeps its stable address and wire protocol. Each
// generation gets the exact version, worker and binary it pinned. New
// modules get versioned paths so old documents never receive new bytes.
assert.match(pin.version, /^\d+\.\d+\.\d+$/);
const engines = {
  current: {
    id: release,
    worker: candidate ? 'worker.js' : 'worker-' + pin.version + '.js',
    binary: candidate ? 'slic3r.wasm' : 'slic3r-u1-' + pin.version + '.wasm',
  },
};
const modules = { current: raw };
if (!candidate) {
  function older(generation, directory, source, worker, binary, id) {
    const files = {
      ...raw,
      'version.js': text('version-242.js'),
      'worker.js': text(source),
      'slic3r.mjs': read(directory + '/slic3r.mjs', 'utf8'),
      'slic3r.wasm': read(directory + '/slic3r.wasm'),
    };
    assert(files['version.js'].includes("'Snapmaker Orca " + pin.previousVersion + "'"));
    assert.equal(releaseOf(files), id, 'Review the ' + generation + ' compatibility bundle.');
    engines[generation] = { id, worker, binary };
    modules[generation] = files;
  }
  older('legacy', 'artifacts-217', 'worker-214.js', 'worker-214.js', 'slic3r.wasm',
    '6dcda9e4389fd8b1be469ca79b90f2814a1136ce6956a73f2b17b354dc731184');
  older('standard', 'artifacts-217', 'worker-217.js', 'worker-217.js', 'slic3r.wasm',
    '878fc1c14101ae94924980541f495e950bfeb35ba5070c238022e7453cd5e964');
  older('enhanced', 'artifacts-218', 'worker-218.js', 'worker.js', 'slic3r-u1.wasm',
    '83c0dea27207840b55de7ab75777a2f6e1f53a1a820788a67017ca0cdb9d674c');

  const credits = read('engine-notices.txt','utf8');
  for (const [mode, pins] of [
    ['current', pin.artifacts], ['enhanced', pin.u1Compatibility], ['standard', pin.compatibility]
  ]) {
    for (const [file, hash] of Object.entries(pins)) {
      assert.equal(digest(modules[mode][file]), hash, mode + ' ' + file);
      assert(credits.includes(hash), 'Review notices after an engine update.');
    }
  }
  assert(credits.includes(pin.profile));
  execFileSync(process.execPath,['package-source.mjs'],{stdio:'inherit'});
}
rmSync(root, {recursive:true, force:true});
mkdirSync(web, {recursive:true});
for (const name of ['_headers','_redirects']) write(join(root,name), text(name));
for (const name of ['AGPL-3.0.txt','engine-notices.txt','NOTICE']) emit(name, read(name));
for (const name of ['icon.svg','icon128.png','style.css','EXCHANGE.md']) emit(name, read('standalone/' + name));
emit('release.json', JSON.stringify({ release, standardRelease: engines.standard?.id ?? release }) + '\n');
emit('profile.3mf', raw['profile.3mf']);
// All threads use the same verified immutable blob, including child
// threads that would ordinarily load a sibling via a URL relative to it.
const thread = 'new URL("slic3r.mjs",import.meta.url)';
for (const [mode, target] of Object.entries(engines)) {
  const files = modules[mode];
  const glue = files['slic3r.mjs'];
  assert.equal(glue.split(thread).length, 2, 'Review Emscripten thread boot after upgrade.');
  assert(glue.includes('async function createSlic3r('));
  emit(target.worker, [glue.replace(thread, 'import.meta.url'), files['version.js'], files['worker.js']].join('\n'));
  emit(target.binary, files['slic3r.wasm']);
}

const source = {files:[]};
let parts = '<p>Internal candidate build. Do not distribute.</p>';
if (!candidate) {
  const zip = read(join(out, 'source.zip'));
  source.sha256 = digest(zip);
  // A static host can serve each piece within a 25 MiB asset limit.
  const length = 20 * 1024 * 1024;
  for (let offset = 0; offset < zip.length; offset += length) {
    const name = 'source.zip.' + String(source.files.length + 1).padStart(3, '0');
    source.files.push(name);
    emit(name, zip.subarray(offset, offset + length));
  }
  emit('source.json', JSON.stringify(source,null,2) + '\n');
  parts = '<details id="parts"><summary>Download source in parts · ' + Math.ceil(zip.length / 1048576) + ' MB</summary>' +
    '<p id="source-error" role="alert" hidden>Could not download and verify the full ZIP. Reconnect or try the individual files.</p>' +
    '<p>Download every part to the same folder and join them in order. Compare the SHA-256 checksum below, then extract the ZIP and open BUILD-STANDALONE.md.</p><p>' +
    source.files.map((file, i) => '<a href="' + file + '" download>Part ' + (i+1) + '</a>').join(' ') +
    '</p><p><code>cat source.zip.0* &gt; U1-Plate-Slicer-source.zip</code></p><p>SHA-256<br><code>' + source.sha256 + '</code></p></details>';
}
for (const entry of ['exchange', 'index']) {
  const frontend = entry === 'index';
  const targets = frontend ? {current: engines.current} : engines;
  const files = new Set(['profile.3mf', ...Object.values(targets).flatMap(e => [e.worker, e.binary])]);
  if (frontend) for (const name of source.files) files.add(name);
  const header = [
    'const engines = ' + JSON.stringify(targets) + ';',
    'const pins = ' + JSON.stringify(Object.fromEntries(Array.from(files, f => [f, integrity(f)]))) + ';',
    frontend ? raw['version.js'] + 'const source = ' + JSON.stringify(source) + ';' : '',
    text('boot.js'), text(entry + '.js')
  ].join('\n');
  emit(entry + '.js', header);
  emit(entry + '.html', text(entry + '.html')
    .replace('<script type="module"', '<script type="module" integrity="' + sri(header) + '"')
    .replace('href="style.css"', 'href="style.css" integrity="' + integrity('style.css') + '"')
    .replace('<!-- SOURCE_PARTS -->', parts));
}
const resources = Object.fromEntries(readdirSync(web).sort().filter(f => !f.startsWith('source.')).map(f => [f,integrity(f)]));
const revision = digest(JSON.stringify(resources) + text('sw.js') + text('_headers'));
emit('sw.js', 'const revision = "' + revision + '";\nconst resources = ' + JSON.stringify(resources) + ';\n' + text('sw.js'));
if (!candidate) {
  const files = ['source.zip',...readdirSync(root,{recursive:true}).sort().filter(n => n !== 'v1').map(n => 'web/' + n)];
  write(join(out,'SHA256SUMS'),files.map(f=>digest(read(join(out,f))) + '  ' + f + '\n').join(''));
}
console.log((candidate ? 'Internal candidate' : 'Web app') + ': ' + root + ' · ' + release);
