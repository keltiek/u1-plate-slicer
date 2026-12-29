// SPDX-License-Identifier: AGPL-3.0-only
// Each document handles one file. Static resources load from this origin.
// File exchange stays in the browser. See EXCHANGE.md.
let worker, port, timeout, legacy = false, standard = false;
function stop() {
  clearTimeout(timeout);
  worker?.terminate();
  port?.close();
}
function finish(result, transfer = []) {
  try { port.postMessage({ ...result, release: legacy ? previousRelease : standard ? standardRelease : release }, transfer); } finally { stop(); }
}
window.addEventListener('pagehide', stop);
async function receive(event) {
  if (
    self === top || top !== parent || event.source !== parent ||
    !/^chrome-extension:\/\/[a-p]{32}$/.test(event.origin) ||
    event.ports.length !== 1 || event.data?.protocol !== 'plate-files/1'
  ) return;
  window.removeEventListener('message', receive);
  port = event.ports[0];
  const { kind, bytes } = event.data;
  legacy = !!previousRelease && event.data.release === undefined;
  const preferred = event.data.release === standardRelease && event.data.preferred === release;
  standard = !!standardRelease && event.data.release === standardRelease && !preferred;
  const largeAssembly = event.data.largeAssembly === true;
  if ((largeAssembly && event.data.release !== release) ||
      (!legacy && !standard && !preferred && event.data.release !== undefined && event.data.release !== release))
    return finish({ error: 'The local slicer has changed. Update Print Lab and reload.' });
  try {
    timeout = setTimeout(() => finish({error: 'Slicing timed out.'}), 900000);
    if (kind === 'sample' && bytes === undefined) {
      await loadEngine(legacy, standard);
      const file = await verified('profile.3mf');
      return finish({format:'3mf', bytes:file}, [file]);
    }
    if (kind !== 'slice' || !(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > (legacy ? 100 : 128) * 1024 * 1024)
      throw Error('Choose a single 3MF up to ' + (legacy ? 100 : 128) + ' MiB.');
    port.postMessage({progress: 'Reading the 3MF…'});
    const [{module, binary}, inputSha256] = await Promise.all([loadEngine(legacy, standard), sha256(bytes)]);
    worker = new Worker(module, {type:'module'});
    worker.onmessage = ({ data }) => {
      if (data.progress) return port.postMessage({ progress: data.progress });
      if (data.bytes instanceof ArrayBuffer)
        return finish({ format:'gcode', inputSha256, bytes:data.bytes, warnings:data.warnings,
          ...(data.repairs && {repairs:data.repairs}) }, [data.bytes]);
      finish({error:data.error || 'Invalid result.'});
    };
    worker.onerror = worker.onmessageerror = () => finish({error:'Slicing stopped. Try a smaller plate.'});
    worker.postMessage({bytes, binary, largeAssembly}, [bytes]);
  } catch (e) {
    finish({error:e.message || 'Could not process this file.'});
  }
}
window.addEventListener('message', receive);
