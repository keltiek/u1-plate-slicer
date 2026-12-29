// SPDX-License-Identifier: AGPL-3.0-only
// One project per worker. The caller terminates this worker after any result,
// including cancellation, so no project or engine heap survives between jobs.
// The build supplies createSlic3r and version in this verified worker module.

const MiB = 1024 * 1024;
const invalid = 'Choose a complete single-plate 3MF exported for the Snapmaker U1.';
const decoder = new TextDecoder('utf-8', { fatal: true });

function requireValid(condition, message = invalid) {
  if (!condition) throw Error(message);
}

// Read only the two small configuration parts. The embedded slicer reads the
// mesh itself. This is a compatibility check, not a way to trust third-party
// instructions or custom macros embedded in a project.
async function checkProject(bytes, assembly) {
  requireValid(bytes instanceof ArrayBuffer && bytes.byteLength >= 22 && bytes.byteLength <= 128 * MiB);
  const zip = new DataView(bytes);
  const u16 = at => zip.getUint16(at, true);
  const u32 = at => zip.getUint32(at, true);
  const part = (at, length) => new Uint8Array(bytes, at, length);
  let end = bytes.byteLength - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && u32(end) !== 0x06054b50) end--;
  requireValid(end >= min && end + 22 + u16(end + 20) === bytes.byteLength);
  const count = u16(end + 10);
  let offset = u32(end + 16);
  requireValid(count > 0 && count <= 4096 && offset + u32(end + 12) === end);
  requireValid(u32(end + 4) === 0 && u16(end + 8) === count);
  const names = new Set();
  const config = new Map();
  let total = 0, meshSize = 0, nextLocal = 0;
  // The assembly path accepts only the seven parts of a freshly prepared
  // plate. A project's own metadata can never switch the size limits.
  const allowed = new Set(['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model',
    '3D/_rels/3dmodel.model.rels', 'Metadata/project_settings.config', 'Metadata/model_settings.config']);
  if (assembly) requireValid(count === 7);
  for (let i = 0; i < count; i++) {
    requireValid(offset + 46 <= end && u32(offset) === 0x02014b50);
    const method = u16(offset + 10), compressed = u32(offset + 20), size = u32(offset + 24);
    const local = u32(offset + 42), length = u16(offset + 28);
    requireValid(!(u16(offset + 8) & 1) && (method === 8 || method === 0));
    requireValid(local + 30 <= u32(end + 16) && u32(local) === 0x04034b50);
    requireValid(u16(local + 26) === length && u16(local + 8) === method);
    const start = local + 30 + length + u16(local + 28);
    requireValid(start + compressed <= u32(end + 16));
    total += size;
    const name = decoder.decode(part(offset + 46, length));
    const mesh = /^3D\/Objects\/[^/]+\.model$/i.test(name);
    if (assembly) {
      requireValid(local === nextLocal && method === 8 && !(u16(offset + 8) & ~0x806) &&
        u16(local + 6) === u16(offset + 8) && u32(local + 14) === u32(offset + 16) &&
        u32(local + 18) === compressed && u32(local + 22) === size && compressed && size);
      nextLocal = start + compressed;
      if (mesh) {
        requireValid(!meshSize && size > 224 * MiB && size <= 704 * MiB && size <= compressed * 12 &&
          !/[\x00-\x1f:%?#]/.test(name));
        meshSize = size;
      } else requireValid(allowed.delete(name) && size <= 4 * MiB);
      requireValid(total - meshSize <= 16 * MiB);
    } else {
      requireValid(total <= 320 * MiB, 'The plate expands beyond 320 MiB. Export a smaller plate.');
      requireValid(size <= (mesh ? 192 : 160) * MiB,
        mesh ? 'One prepared mesh exceeds 192 MiB. Simplify the model in Orca.' : 'One project entry exceeds 160 MiB.');
    }
    requireValid(name === decoder.decode(part(local + 30, length)));
    requireValid(!names.has(name) && !name.startsWith('/') && !/[\\\0]/.test(name) && !name.split('/').includes('..'));
    names.add(name);
    offset += 46 + length + u16(offset + 30) + u16(offset + 32);
    if (!/^Metadata\/(project|model)_settings\.config$/.test(name)) continue;
    requireValid(size > 0 && size <= 4 * MiB);
    let stream = new Blob([part(start, compressed)]).stream();
    if (method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const output = new Uint8Array(size);
    let written = 0;
    const reader = stream.getReader();
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      requireValid(written + chunk.length <= size);
      output.set(chunk, written);
      written += chunk.length;
    }
    requireValid(written === size);
    config.set(name, decoder.decode(output));
  }
  requireValid(offset === end && names.has('3D/3dmodel.model') && config.size === 2);
  const model = config.get('Metadata/model_settings.config');
  requireValid((model.match(/<plate(?=[\s>])/g) || []).length === 1,
    'This slicer takes one plate at a time. Export the plate you want as its own 3MF.');
  const settings = JSON.parse(config.get('Metadata/project_settings.config'));
  if (assembly) {
    const parts = model.match(/<part(?=[\s>])/g)?.length || 0;
    requireValid(meshSize && !allowed.size && nextLocal === u32(end + 16) && parts >= 2 && parts <= 512 &&
      (model.match(/<model_instance(?=[\s>])/g) || []).length === 1 &&
      (model.match(/<object(?=[\s>])/g) || []).length === 1 &&
      settings?.printer_settings_id === 'Snapmaker U1 (0.4 nozzle)' &&
      settings.print_sequence === 'by layer' && settings.nozzle_diameter?.length === 4 &&
      !settings.mixed_filament_definitions);
  }
  requireValid(settings?.printer_model === 'Snapmaker U1', 'Choose a project prepared for the Snapmaker U1.');
  requireValid(Array.isArray(settings.nozzle_diameter) && settings.nozzle_diameter.length &&
    settings.nozzle_diameter.every(d => Number(d) === 0.4), 'This edition requires a 0.4 mm nozzle profile.');
  const materials = settings.filament_type;
  requireValid(Array.isArray(materials) && materials.length > 0 && materials.length <= 4);
  if (!materials.every(m => m === 'PLA')) {
    const vector = (key, check) => Array.isArray(settings[key]) &&
      settings[key].length === materials.length && settings[key].every((v,i) => check(v,materials[i]));
    const temperatures = { PLA:'220', PETG:'255', TPU:'240' };
    const beds = { PLA:'65', PETG:'80', TPU:'35' };
    requireValid(!assembly && !settings.mixed_filament_definitions &&
      (materials.every(m => m === 'TPU') ||
        (materials.includes('PETG') && materials.every(m => m === 'PETG' || m === 'PLA') &&
          (materials.filter(m => m === 'PLA').length <= 1 || materials.filter(m => m === 'PETG').length === 1))) &&
      settings.printer_settings_id === 'Snapmaker U1 (0.4 nozzle)' &&
      settings.print_sequence === 'by layer' && settings.nozzle_diameter.length === 4 &&
      settings.curr_bed_type === 'Textured PEI Plate' &&
      vector('filament_settings_id', (v,m) => v === 'Generic ' + m + ' @U1 0.4 nozzle') &&
      vector('filament_volume_type', v => v === 'standard') &&
      vector('filament_diameter', v => v === '1.75') &&
      vector('filament_max_volumetric_speed', (v,m) => typeof v === 'string' &&
        /^\d{1,2}(?:\.\d{1,3})?$/.test(v) && +v >= 1 && +v <= (m === 'TPU' ? 3.2 : 12)) &&
      ['','_initial_layer'].every(end =>
        vector('nozzle_temperature' + end, (v,m) => v === temperatures[m]) &&
        vector('textured_plate_temp' + end, (v,m) => v === beds[m])),
    'Choose a verified U1 material preset and the matching build plate.');
  }
  requireValid(!settings.post_process?.length, 'Remove post-processing scripts and export the project again.');
  return new Set(materials).size > 1;
}

if (self.name !== 'em-pthread') self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    requireValid(self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined',
      'The slicer needs an isolated browser page. Open U1 Plate Slicer directly.');
    postMessage({ progress: 'Checking the project…' });
    let mixed;
    try {
      mixed = await checkProject(data?.bytes, data?.largeAssembly === true);
    } catch (error) {
      if (error.constructor === Error) throw error;
      throw Error(invalid);
    }
    const warnings = new Set();
    let lastStep = '', attempts = 0, overflow = false;
    function report(line) {
      const match = /^\[orcaxr\] (\d{1,3}% .+)/.exec(line);
      if (match && lastStep !== match[1]) {
        lastStep = match[1];
        postMessage({ progress: lastStep.slice(0, 130) });
      }
      // The predictor checks the first material. The editor independently
      // checks actual support extrusion and requires review for mixed jobs.
      if (line.endsWith('SupportSpotsGenerator does not currently handle different materials properly, only first will be used')) return;
      if (/lost branch|warning[: \]]|failed to generate|\[(?:error|fatal)\]|critical: 1/i.test(line)) {
        const message = line.replace(/^(?:\[[^\]]+\]\s*)+/, '').slice(0, 200);
        if (message.endsWith(', input polygons will be rotated back and forth.')) attempts++;
        if (message === 'Orca recommends checking unsupported overhangs.') overflow = true;
        if (warnings.size < 8) warnings.add(message);
        else if (!warnings.has(message)) overflow = true;
      }
    }
    postMessage({ progress: 'Loading the local slicer…' });
    const engine = await createSlic3r({ locateFile: () => data.binary, print: report, printErr: report });
    requireValid(engine.versionString() === version, 'The slicer version does not match its engine.');
    engine.FS.writeFile('/tmp/plate.3mf', new Uint8Array(data.bytes));
    const status = engine.slicePlateFile();
    if (status.startsWith('ORCAXR_ERROR:')) throw Error(status.slice(13, 420).trim() || invalid);
    requireValid(/^\d{1,8},\d{1,8},[0-3]$/.test(status));
    const [succeeded, failed, notices] = status.split(',').map(Number);
    // Only the native non-critical SlicingNeedSupportOn notification is an
    // advisory. The same words in a log do not qualify for this exception.
    if (notices & 1) warnings.add('Orca recommends checking unsupported overhangs.');
    if (notices & 2) warnings.add('Orca reported an unresolved print step. Inspect the plate in Snapmaker Orca.');
    const repairs = { succeeded, failed, attempts };
    if (overflow || attempts !== succeeded + failed)
      warnings.add('Orca returned incomplete geometry diagnostics. Check the original plate.');
    const file = '/tmp/orcaxr_out.gcode';
    const size = engine.FS.stat(file).size;
    requireValid(size > 0 && size <= 192 * MiB, 'The G-code exceeds 192 MiB. Try a smaller plate.');
    const bytes = engine.FS.readFile(file);
    engine.FS.unlink(file);
    const header = new TextDecoder().decode(bytes.subarray(0, 8192));
    const tail = new TextDecoder().decode(bytes.subarray(-512 * 1024));
    requireValid(bytes.byteLength === size && bytes.buffer.byteLength === size &&
      header.startsWith('; HEADER_BLOCK_START') && tail.includes('; EXECUTABLE_BLOCK_END') &&
      tail.includes('; CONFIG_BLOCK_END') && /^; printer_model = Snapmaker U1\r?$/m.test(tail) &&
      /^; total layer number: [1-9]\d*/m.test(header), 'The slicer could not produce a complete U1 file.');
    postMessage({ bytes: bytes.buffer, warnings: Array.from(warnings), repairs, mixed }, [bytes.buffer]);
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : invalid });
  }
};
