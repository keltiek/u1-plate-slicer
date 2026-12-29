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
async function checkProject(bytes) {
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
  let total = 0;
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
    requireValid(total <= 320 * MiB, 'The plate expands beyond 320 MiB. Export a smaller plate.');
    requireValid(size <= (mesh ? 192 : 160) * MiB,
      mesh ? 'One prepared mesh exceeds 192 MiB. Simplify the model in Orca.' : 'One project entry exceeds 160 MiB.');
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
  requireValid(settings?.printer_model === 'Snapmaker U1', 'Choose a project prepared for the Snapmaker U1.');
  requireValid(Array.isArray(settings.nozzle_diameter) && settings.nozzle_diameter.length &&
    settings.nozzle_diameter.every(d => Number(d) === 0.4), 'This edition requires a 0.4 mm nozzle profile.');
  const materials = settings.filament_type;
  requireValid(Array.isArray(materials) && materials.length > 0 && materials.length <= 4 &&
    materials.every(m => m === 'PLA'), 'Use a project with one to four plain PLA filaments.');
  requireValid(!settings.post_process?.length, 'Remove post-processing scripts and export the project again.');
}

if (self.name !== 'em-pthread') self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    requireValid(self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined',
      'The slicer needs an isolated browser page. Open U1 Plate Slicer directly.');
    postMessage({ progress: 'Checking the project…' });
    try {
      await checkProject(data?.bytes);
    } catch (error) {
      if (error.constructor === Error) throw error;
      throw Error(invalid);
    }
    const warnings = new Set();
    let lastStep = '';
    function report(line) {
      const match = /^\[orcaxr\] (\d{1,3}% .+)/.exec(line);
      if (match && lastStep !== match[1]) {
        lastStep = match[1];
        postMessage({ progress: lastStep.slice(0, 130) });
      }
      // This diagnostic concerns interactions between different materials.
      // All input material slots were checked to be PLA above.
      if (line.endsWith('SupportSpotsGenerator does not currently handle different materials properly, only first will be used')) return;
      if (/lost branch|warning[: \]]|failed to generate|\[(?:error|fatal)\]|critical: 1/i.test(line) && warnings.size < 8)
        warnings.add(line.replace(/^(?:\[[^\]]+\]\s*)+/, '').slice(0, 200));
    }
    postMessage({ progress: 'Loading the local slicer…' });
    const engine = await createSlic3r({ locateFile: () => data.binary, print: report, printErr: report });
    requireValid(engine.versionString() === version, 'The slicer version does not match its engine.');
    engine.FS.writeFile('/tmp/plate.3mf', new Uint8Array(data.bytes));
    const gcode = engine.sliceProjectSync('/tmp/plate.3mf', 1, '{}');
    if (gcode.startsWith('ORCAXR_ERROR:')) throw Error(gcode.slice(13, 420).trim() || invalid);
    requireValid(gcode.startsWith('; HEADER_BLOCK_START') && gcode.includes('; EXECUTABLE_BLOCK_END') &&
      gcode.includes('; CONFIG_BLOCK_END') && /^; printer_model = Snapmaker U1\r?$/m.test(gcode) &&
      /^; total layer number: [1-9]\d*/m.test(gcode), 'The slicer could not produce a complete U1 file.');
    const { buffer } = new TextEncoder().encode(gcode);
    requireValid(buffer.byteLength <= 128 * MiB, 'The G-code exceeds 128 MiB. Try a smaller plate.');
    postMessage({ bytes: buffer, warnings: Array.from(warnings) }, [buffer]);
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : invalid });
  }
};
