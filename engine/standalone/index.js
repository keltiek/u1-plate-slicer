// SPDX-License-Identifier: AGPL-3.0-only


const byId = id => document.getElementById(id);
byId('version').textContent = version;
const maxBytes = 128 * 1024 * 1024;
const labels = {
  ready: ['Check your project', 'The slicer keeps the settings and printer instructions in this file. Continue only if you trust its source.'],
  running: ['Slicing this plate', 'Keep this tab open. You can cancel at any time.'],
  complete: ['Your G-code is ready', 'Review the saved file in your usual slicer. Check the build surface, filament order and supports before printing.'],
};
const initial = [byId('heading').textContent, byId('subtitle').textContent];
let selection, active, resultUrl, isSample = false, loadingSample = false;

function releaseFile() {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = undefined;
  byId('download').removeAttribute('href');
}

function screen(stage, message = '') {
  const [heading, subtitle] = labels[stage] || initial;
  byId('heading').textContent = heading;
  byId('subtitle').textContent = stage === 'ready' && isSample
    ? 'This practice cube uses the Cool Plate setting. Your U1 may have a different surface. Only use this sample to try slicing.'
    : subtitle;
  byId('choose').textContent = stage === 'start' ? 'Choose 3MF' : 'Choose another';
  byId('choose').classList.toggle('primary', stage === 'start');
  byId('error').textContent = message;
  byId('error').hidden = !message;
  byId('sample').hidden = stage !== 'start';
  byId('limits').hidden = stage !== 'start';
  byId('selection').hidden = stage === 'start';
  byId('choose').hidden = stage === 'running';
  byId('slice').hidden = stage !== 'ready';
  byId('working').hidden = byId('cancel').hidden = stage !== 'running';
  byId('result').hidden = byId('download').hidden = stage !== 'complete';
  byId('warnings').hidden = stage !== 'complete' || !byId('warnings').textContent;
  byId('heading').focus({ preventScroll: true });
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024
    ? (bytes / (1024 * 1024)).toFixed(1) + ' MB'
    : Math.ceil(bytes / 1024) + ' KB';
}

function select(file, sample = false) {
  releaseFile();
  selection = undefined;
  if (!file || !/\.3mf$/i.test(file.name) || !file.size || file.size > maxBytes) {
    screen('start', 'Choose one non-empty 3MF file up to 128 MiB.');
    return;
  }
  selection = file;
  isSample = sample;
  byId('filename').textContent = file.name;
  byId('size').textContent = formatSize(file.size);
  screen('ready');
}

byId('choose').onclick = () => byId('file').click();
byId('file').onchange = e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file && !active && !loadingSample) select(file);
};
byId('sample').onclick = async () => {
  loadingSample = byId('sample').disabled = byId('choose').disabled = true;
  try {
    const sample = await verified('profile.3mf');
    select(new File([sample], 'U1-Generic-PLA.3mf'), true);
  } catch {
    screen('start', 'Could not load the sample. Choose a local project instead.');
  } finally {
    loadingSample = byId('sample').disabled = byId('choose').disabled = false;
  }
};
window.ondragover = event => {
  event.preventDefault();
  if (active || loadingSample) return;
  event.dataTransfer.dropEffect = 'copy';
  byId('drop').classList.add('over');
};
window.ondragleave = event => {
  if (!event.relatedTarget) byId('drop').classList.remove('over');
};
window.ondrop = event => {
  event.preventDefault();
  byId('drop').classList.remove('over');
  if (active || loadingSample) return;
  const files = event.dataTransfer.files;
  select(files.length === 1 ? files[0] : null);
};

function finish(job) {
  clearInterval(job.interval);
  clearTimeout(job.timeout);
  job.worker?.terminate();
  active = undefined;
}
function failed(job, message) {
  if (job !== active) return;
  finish(job);
  screen('ready', message);
}
function report(buffer, warnings) {
  // Read only the header and the trailing statistics, even on large jobs.
  const text = new TextDecoder();
  const header = text.decode(buffer.slice(0, 2048));
  const tail = text.decode(buffer.slice(-512 * 1024));
  const layers = /^; total layer number: (\d+)/m.exec(header)?.[1];
  const duration = /^; estimated printing time \(normal mode\) = ([^\r\n]{1,48})/m.exec(tail)?.[1];
  const grams = /^; total filament used \[g\] = ([\d.]+)/m.exec(tail)?.[1];
  const bed = /^; curr_bed_type = ([^\r\n]{1,64})/m.exec(tail)?.[1];
  byId('layers').textContent = layers || '—';
  byId('duration').textContent = duration || '—';
  byId('weight').textContent = grams ? grams + ' g' : '—';
  byId('bed').textContent = [bed, formatSize(buffer.byteLength) + ' G-code'].filter(Boolean).join(' · ');
  byId('warnings').textContent = warnings.length ? ['Review these slicer warnings', ...warnings].join('\n') : '';
  resultUrl = URL.createObjectURL(new Blob([buffer], { type: 'application/octet-stream' }));
  byId('download').href = resultUrl;
  byId('download').download = selection.name.replace(/\.3mf$/i, '.gcode');
  screen('complete');
}

byId('cancel').onclick = () => {
  if (!active) return;
  finish(active);
  screen('ready');
};
byId('slice').onclick = async () => {
  if (active || !selection) return;
  releaseFile();
  const job = {};
  active = job;
  const start = performance.now();
  byId('elapsed').textContent = '0s';
  byId('status').textContent = 'Opening the project…';
  byId('progress').removeAttribute('value');
  screen('running');
  job.interval = setInterval(() => {
    byId('elapsed').textContent = Math.floor((performance.now() - start) / 1000) + 's';
  }, 1000);
  job.timeout = setTimeout(() => failed(job, 'Slicing exceeded 15 minutes. Try a smaller plate.'), 900000);
  const stopped = () => failed(job, 'The slicer stopped. Try a smaller project or close other tabs.');
  try {
    const [{module, binary}, buffer] = await Promise.all([loadEngine(), selection.arrayBuffer()]);
    if (active !== job) return;
    const worker = new Worker(module, { type: 'module' });
    job.worker = worker;
    worker.onerror = worker.onmessageerror = stopped;
    worker.onmessage = ({ data }) => {
      if (active !== job) return;
      if (data.progress) {
        byId('status').textContent = data.progress;
        const percent = /^(\d+)%/.exec(data.progress);
        if (percent) byId('progress').value = Number(percent[1]);
      } else if (data.error) {
        failed(job, data.error);
      } else if (data.bytes instanceof ArrayBuffer && data.bytes.byteLength) {
        finish(job);
        try {
          if (data.mixed) data.warnings.push('Check the support tool and contact layers. Orca estimates unsupported areas using the first material.');
          report(data.bytes, data.warnings);
        } catch {
          screen('ready', 'Could not save this result. Try slicing a smaller plate.');
        }
      } else {
        stopped();
      }
    };
    worker.postMessage({ bytes: buffer, binary }, [buffer]);
  } catch (error) {
    failed(job, error.message || 'Check your connection and try again.');
  }
};

cached.then(ok => {
  byId('offline').textContent = ok
    ? 'Ready to slice offline in this browser'
    : 'Keep your internet connection on to load the slicer';
});

byId('source').hidden = !source.files.length;
byId('source').onclick = async event => {
  event.preventDefault();
  const link = byId('source');
  if (link.getAttribute('aria-busy') === 'true') return;
  link.setAttribute('aria-busy', 'true');
  const label = link.querySelector('span');
  try {
    const chunks = [];
    for (const name of source.files) {
      label.textContent = 'Source · ' + (chunks.length + 1) + '/' + source.files.length;
      chunks.push(await verified(name));
    }
    const archive = new Blob(chunks, { type: 'application/zip' });
    if (await sha256(await archive.arrayBuffer()) !== source.sha256)
      throw Error('Source archive mismatch');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(archive);
    a.download = 'U1-Plate-Slicer-source.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch {
    byId('parts').open = true;
    byId('parts').scrollIntoView();
    byId('source-error').hidden = false;
  } finally {
    link.removeAttribute('aria-busy');
    label.textContent = 'Source code';
  }
};
