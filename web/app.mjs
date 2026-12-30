import { createLibrary } from './library.mjs';
import { SOURCE_MAX, validateSource, portableProject, readProject, batchZip } from './files.mjs';
import { imageToImageGraph, presets, applyPreset, importWorkflow, memoryWarning, modelDownload, validateSettings, fields, projectKeys, img2imgNodeTypes, defaults, patchGraph, compileWorkflow, historyResult, randomSeed } from './workflow.mjs';

const $ = id => document.getElementById(id);
const form = $('settings');
const ROOT = new URL('../', document.baseURI).pathname.replace(/\/$/, '');
const apiPath = path => ROOT + path;
function storageFor(key) {
  try { return globalThis[key]; } catch { return null; }
}
const localStorage=storageFor('localStorage'), sessionStorage=storageFor('sessionStorage');
const PENDING = 'moss-studio.pending.v1';
const THEME = 'moss-studio.theme';
let selected = 0, library, checking = false, exporting = false, zipping = false;
const STORE = 'moss-studio.settings.v1';
const JOB = 'moss-studio.job.v1';
let graph, original, schema = {}, state = {}, ready = false, busy = false, uploading = false, active = null, result = null;
let socket, pollTimer, tickTimer, monitoring = false, missed = 0, absent = 0;
const clientId = uniqueID();
function uniqueID() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2,'0')).join('');
}
const expectedModels = ['moss_image_sft_int8_convrot.safetensors', 'moss_image_sft_bf16.safetensors', 'moss_image_base_int8_convrot.safetensors', 'moss_image_base_bf16.safetensors'];

function stored(storage, key) { try { return JSON.parse(storage.getItem(key)); } catch { return null; } }
function persist(storage, key, value) { try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }
function showError(error) {
  $('error').textContent = error.message || String(error);
  $('error').hidden = false;
  if (globalThis.innerWidth <= 760) $('error').scrollIntoView?.({block:'nearest'});
}
function clearError() { $('error').hidden = true; $('error').textContent = ''; }
function errorMessage(body) {
  const lines = [typeof body.error === 'string' ? body.error : body.error?.message || body.error?.details || 'ComfyUI rejected this request.'];
  for (const [id, node] of Object.entries(body.node_errors || {}))
    for (const problem of node.errors || []) lines.push(`Node ${id} (${node.class_type || 'workflow'}): ${problem.message || ''} ${problem.details || ''}`);
  return lines.join('\n');
}
async function request(path, options = {}) {
  const response = await fetch(apiPath(path), {cache:'no-store', signal:AbortSignal.timeout(20000), ...options});
  const text = await response.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = {error: text.slice(0, 500)}; }
  if (!response.ok) throw new Error(`${errorMessage(data)} (HTTP ${response.status})`);
  return data;
}
const post = (path, body) => request(path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
function setConnection(ok, label) {
  $('connection').className = `pill ${ok ? 'connected' : 'disconnected'}`;
  $('connection').replaceChildren(Object.assign(document.createElement('i'), {ariaHidden:'true'}), document.createTextNode(label));
}
function notice(text, warn = false) { $('notice').textContent = text; $('notice').className = 'notice' + (warn ? ' warn' : ''); }
function updateGenerate() {
  $('generate').disabled = !ready || busy || uploading || checking;
  $('portable').disabled = !graph || $('mode').value !== 'img2img' || !$('source_image').value || uploading || exporting;
  $('use-source').disabled = !result || uploading || checking;
  $('recheck').disabled = !graph || checking || uploading;
  $('source-file').disabled = !graph || checking || uploading;
  for (const name of ['load-project','save-project','restore','original-prompt',...Object.keys(presets)]) {
    $(name).disabled = !graph || uploading || checking;
  }
}
function getSpec(key) {
  const [id, name] = fields[key];
  const type = graph.nodes.find(n => n.id === id).type;
  return schema[type]?.input?.required?.[name] || schema[type]?.input?.optional?.[name];
}
function choices(key) {
  const spec = getSpec(key);
  return Array.isArray(spec?.[0]) ? spec[0] : spec?.[1]?.options || [];
}
function resolveModels(settings) {
  const next = {...settings};
  for (const key of ['model','encoder','vae']) {
    const name = next[key], available = choices(key);
    if (!name || available.includes(name)) continue;
    const matches = available.filter(v => v.split(/[\\/]/).pop() === name.split(/[\\/]/).pop());
    if (matches.length === 1) next[key] = matches[0];
  }
  return next;
}
function installationHints() {
  const panel = $('install-hints');
  panel.replaceChildren();
  $('file-checks').replaceChildren();
  for (const key of ['model','encoder','vae']) {
    const installed=choices(key).includes(state[key]);
    addCheck(installed, key + ' · ' + state[key], $('file-checks'));
    if (!state[key] || installed) continue;
    const link = document.createElement('a'), file = modelDownload(state[key]);
    link.href = file?.url || 'https://huggingface.co/Comfy-Org/MOSS-Image/tree/main';
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.textContent = file ? `Download ${file.name} into models/${file.directory}/` : `Browse files for missing ${key}`;
    panel.append(link);
  }
  panel.hidden = !panel.children.length;
  if (!panel.hidden) panel.append(document.createTextNode('After installing, restart ComfyUI and click Check again.'));
}
function renderGuidance() {
  const warning = memoryWarning(state);
  $('memory').textContent = warning; $('memory').hidden = !warning;
  for (const [key, preset] of Object.entries(presets)) {
    const expected = resolveModels(preset.settings);
    const matched = Object.keys(expected).every(k => state[k] === expected[k]);
    $(key).setAttribute('aria-pressed',String(matched));
  }
  installationHints();
}
function modelLabel(name) {
  const file = name.split(/[\\/]/).pop();
  const type = /_sft_/i.test(file) ? 'SFT' : 'Base';
  return `${type} · ${/int8/i.test(file) ? 'INT8' : 'BF16'} — ${name}`;
}
function fillSelect(key, available, expected = [], label = value => value) {
  const select = $(key), selected = state[key];
  select.replaceChildren();
  for (const value of available) select.add(new Option(label(value), value));
  for (const value of [...new Set([...expected, selected])]) {
    if (value == null || available.includes(value)) continue;
    // A nested installed model represents the same canonical missing-file entry.
    if (value !== selected && available.some(v => v.split(/[\\/]/).pop() === value)) continue;
    const option = new Option(`${label(value)} · unavailable`, value);
    option.disabled = true; select.add(option);
  }
  select.value = selected;
}
function readForm() {
  for (const key of projectKeys) {
    const element = $(key);
    if (!element) continue;
    state[key] = typeof original[key] === 'number' ? element.valueAsNumber : element.value;
  }
  return {...state};
}
function applyState(value) {
  state = {...original, ...Object.fromEntries(projectKeys.filter(k => Object.hasOwn(value, k)).map(k => [k, value[k]]))};
  // Keep unsupported/absent combo values visible until a fresh installation check.
  for (const key of projectKeys) {
    const element = $(key);
    if (!element) continue;
    if (element.tagName === 'SELECT' && !Array.from(element.options).some(o => o.value === String(state[key]))) {
      element.add(new Option(String(state[key]) + ' · not checked', state[key]));
    }
    element.value = state[key];
  }
  updateSize();
  updateMode();
}
function updateMode() {
  const experimental = $('mode').value === 'img2img';
  $('source-panel').hidden = !experimental; $('denoise').disabled = experimental;
  $('denoise-help').hidden = !experimental;
  $('strength-value').textContent = Number($('img2img_denoise').value).toFixed(2);
  $('source-ratio').disabled = !state.source_width || !state.source_height;
  const source = $('source_image').value;
  $('source-preview-frame').hidden = !source;
  if (source) {
    const src=imageURL(sourceDescriptor(source));
    if ($('source-preview').getAttribute('src') !== src) $('source-preview').src=src;
  } else $('source-preview').removeAttribute('src');
  $('source-preview-frame').style.aspectRatio = `${$('width').value || 768} / ${$('height').value || 768}`;
  $('source-preview').style.objectFit = $('crop').value === 'disabled' ? 'fill' : 'cover';
}
function readyNotice() {
  if ($('mode').value === 'img2img') notice('Experimental image-to-image is ready to test. Character identity, fine details and precise edits may change.',true);
  else notice(`Ready · ${state.width} × ${state.height} · ${state.steps} steps · ${state.sampler} / ${state.scheduler}`);
}
function updateSize() {
  const w = Number($('width').value), h = Number($('height').value);
  const preset = `${w},${h}`;
  $('size').value = Array.from($('size').options).some(o => o.value === preset) ? preset : 'custom';
  $('size-summary').textContent = `${w || '—'} × ${h || '—'}`;
  $('size-help').textContent = w * h > 1024 * 1024 ? 'Large canvas: test a smaller size first if memory use is uncertain.' : 'Start with a quick test. Larger images need more memory.';
}
function saveLocal() {
  readForm();
  if (Object.values(state).some(v => typeof v === 'number' && !Number.isFinite(v))) {
    $('autosave').textContent = 'Complete numeric fields to save'; return;
  }
  $('autosave').textContent = persist(localStorage, STORE, {settings:state, randomize:$('randomize').checked}) ? 'Saved in this browser' : 'Browser storage unavailable';
}
function addCheck(ok, label, panel=$('checks')) {
  const row = document.createElement('div'); row.className = 'check-row ' + (ok ? 'ok' : 'bad');
  row.textContent = `${ok ? '✓' : '!'} ${label}`; panel.append(row);
}
async function checkConnection() {
  if (!graph) return;
  checking = true; ready = false; updateGenerate(); $('recheck').disabled = true;
  $('checks').replaceChildren();
  try {
    const types = [...new Set(graph.nodes.filter(n => n.type !== 'Note').map(n => n.type))];
    schema = {};
    const nodes = await Promise.all([...new Set([...types,...img2imgNodeTypes])].map(async type => {
      try { return await request('/object_info/' + encodeURIComponent(type)); }
      catch (e) { if (types.includes(type)) throw e; return {}; }
    }));
    schema = Object.assign({}, ...nodes);
    let missing = false;
    for (const type of types) { addCheck(Boolean(schema[type]), type); if (!schema[type]) missing = true; }
    for (const type of img2imgNodeTypes) addCheck(Boolean(schema[type]), `Experimental image-to-image: ${type}`);
    state = resolveModels(readForm());
    fillSelect('model', choices('model').filter(n => /moss[_-]image/i.test(n)), expectedModels, modelLabel);
    fillSelect('encoder', choices('encoder').filter(n => /qwen3[._]5/i.test(n)));
    fillSelect('vae', choices('vae').filter(n => /flux2/i.test(n)));
    for (const key of ['weight_dtype','encoder_device','sampler','scheduler','sampling']) {
      const spec = getSpec(key);
      fillSelect(key, choices(key));
      $(key).disabled = !spec;
    }
    for (const key of Object.keys(fields)) {
      const el = $(key), spec = getSpec(key);
      if (el?.type === 'number' && spec) {
        for (const property of ['min','max']) if (spec[1]?.[property] !== undefined)
          el[property] = Math.min(spec[1][property], Number.MAX_SAFE_INTEGER);
      }
    }
    setConnection(true, 'ComfyUI connected');
    if (missing) throw new Error('Required workflow nodes are missing. Update ComfyUI core, restart it, then click Check again.');
    renderGuidance();
    compileWorkflow(graph, readForm(), schema);
    validateSettings(state);
    ready = true;
    readyNotice();
  } catch (error) {
    ready = false;
    if (!Object.keys(schema).length) setConnection(false, 'Connection unavailable');
    notice(error.message, true);
    $('diagnostics').open = true;
  } finally { checking = false; $('recheck').disabled = false; updateGenerate(); }
}
function revalidate() {
  if (checking || !graph) return;
  if (!Object.keys(schema).length) { ready=false; updateGenerate(); return; }
  try {
    renderGuidance();
    compileWorkflow(graph, readForm(), schema);
    validateSettings(state); ready = true;
    readyNotice();
  } catch (error) { ready = false; notice(error.message, true); }
  updateGenerate();
}
function downloadJSON(name, data) {
  downloadBlob(name, new Blob([JSON.stringify(data,null,2)], {type:'application/json'}));
}
function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function project(settings, run = null) {
  return {format:'moss-studio-project', version:1, studio_version:'1.2.0', workflow_id:graph.id,
    saved_at:new Date().toISOString(), settings, randomize:run ? false : $('randomize').checked,
    result:run ? {prompt_id:run.prompt_id, images:result?.images || [], started_at:run.startedAt} : undefined};
}
function imageURL(image) {
  return apiPath('/view?') + new URLSearchParams({filename:image.filename, subfolder:image.subfolder || '', type:image.type || 'output'});
}
function selectImage(index) {
  const image = result.images[index], url = imageURL(image);
  selected = index;
  library?.select(image);
  $('result-image').src = url; $('result-image').alt = `MOSS image ${index + 1}: ${result.run.settings.prompt.slice(0, 180)}`;
  $('result-image').hidden = false; $('empty').hidden = true; $('expand').hidden = false;
  $('download-image').href = url; $('download-image').download = image.filename;
  for (const [i, button] of Array.from($('thumbnails').children).entries()) button.setAttribute('aria-pressed', String(i === index));
  $('large-image').src = url;
}
function showResult(outcome, run) {
  result = {...outcome, run};
  $('batch-zip').hidden = outcome.images.length < 2;
  $('use-source').disabled = uploading;
  $('thumbnails').replaceChildren();
  if (outcome.images.length > 1) outcome.images.forEach((image, index) => {
    const button = document.createElement('button'); button.type = 'button'; button.ariaLabel = `View image ${index + 1}`;
    const img = document.createElement('img'); img.src = imageURL(image); img.alt = `Image ${index + 1}`;
    button.append(img); button.onclick = () => selectImage(index); $('thumbnails').append(button);
  });
  selectImage(0); $('result-actions').hidden = false;
  $('output-count').textContent = `${outcome.images.length} image${outcome.images.length === 1 ? '' : 's'}`;
  const s = run.settings;
  const method=s.mode==='img2img' ? `Experimental image-to-image · Strength ${s.img2img_denoise} · ` : '';
  $('result-meta').textContent = `${method}${s.width} × ${s.height} · ${s.steps} steps · Seed ${s.seed} · ${s.model} · Saved in ComfyUI/output/${s.prefix}`;
}
function connectSocket() {
  if (socket) { socket.onclose = null; socket.close(); }
  const url = new URL(apiPath('/ws'), location.origin); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('clientId', clientId);
  socket = new WebSocket(url);
  socket.onmessage = event => {
    if (typeof event.data !== 'string' || !active) return;
    let message; try { message = JSON.parse(event.data); } catch { return; }
    const d = message.data || {};
    if (d.prompt_id !== active.prompt_id) return;
    if (message.type === 'progress' && d.max > 0) {
      $('progress').max = d.max; $('progress').value = d.value;
      $('job-state').textContent = 'Generating your image';
      $('job-detail').textContent = `Sampling step ${d.value} of ${d.max}`;
    } else if (message.type === 'executing' && d.node) {
      $('progress').removeAttribute('value');
      const node = (active.workflow || graph).nodes.find(n => String(n.id) === String(d.node));
      $('job-state').textContent = 'Generating your image'; $('job-detail').textContent = node?.title || `Running node ${d.node}`;
    }
  };
  // HTTP polling continues even when live progress is unavailable.
  socket.onerror = () => {};
}
function endJob(label) {
  if (active && stored(localStorage,PENDING)?.prompt_id === active.prompt_id) persist(localStorage,PENDING,null);
  busy = false; active = null; clearTimeout(pollTimer); clearInterval(tickTimer);
  $('job-state').textContent = label; $('cancel').hidden = true;
  $('progress').max = 1; $('progress').value = label === 'Image complete' ? 1 : 0;
  updateGenerate();
}
async function monitor() {
  if (!active || monitoring) return;
  monitoring = true;
  const run = active;
  try {
    const history = await request('/history/' + encodeURIComponent(run.prompt_id));
    if (active !== run) return;
    if (missed) clearError();
    setConnection(true, 'ComfyUI connected');
    const outcome = historyResult(history, run.prompt_id);
    if (outcome && ['complete','error','cancelled'].includes(outcome.state)) {
      if (outcome.state === 'complete') {
        showResult(outcome,run);
        if (!run.completed) library?.remember(run,outcome.images);
        persist(sessionStorage, JOB, {...run, completed:true});
        endJob('Image complete'); $('job-detail').textContent = 'Saved by ComfyUI. Your image is ready below.';
      } else {
        persist(sessionStorage, JOB, null); endJob(outcome.state === 'cancelled' ? 'Job cancelled' : 'Generation failed');
        showError(outcome.message); $('job-detail').textContent = 'Check the message above or open ComfyUI for details.';
      }
      return;
    }
    const queue = await request('/queue');
    if (active !== run) return;
    missed = 0;
    const running = (queue.queue_running || []).some(row => row[1] === run.prompt_id);
    const position = (queue.queue_pending || []).findIndex(row => row[1] === run.prompt_id);
    if (running || position >= 0) absent = 0; else absent++;
    if (running) {
      if ($('job-state').textContent !== 'Generating your image') $('job-state').textContent = 'Generating your image';
      if (!$('progress').hasAttribute('value')) $('job-detail').textContent = 'Loading models or executing the workflow. This can take several minutes.';
    } else if (position >= 0) {
      $('job-state').textContent = 'Queued'; $('job-detail').textContent = `Waiting in ComfyUI · ${position} job${position === 1 ? '' : 's'} ahead`;
    } else if (absent >= 3) {
      persist(sessionStorage, JOB, null); endJob('Job no longer in queue');
      $('job-detail').textContent = 'It may have been removed or ComfyUI restarted. Check ComfyUI before trying again.';
      return;
    }
  } catch (error) {
    missed++; setConnection(false, 'Reconnecting');
    $('job-detail').textContent = `Connection interrupted. Tracking job ${run.prompt_id}; do not submit another copy.`;
    if (missed === 3) showError('Could not contact ComfyUI. Keep it running; this page will retry. A job already accepted by ComfyUI may still be generating.');
  } finally {
    monitoring = false;
    if (active) pollTimer = setTimeout(monitor, missed ? 5000 : 1800);
  }
}
function track(run) {
  active = run; busy = true; missed = 0; absent = 0; updateGenerate();
  $('job-panel').hidden = false; $('cancel').hidden = false; $('cancel').disabled = false;
  $('job-state').textContent = 'Queued'; $('job-detail').textContent = `Job ${run.prompt_id}`; $('progress').removeAttribute('value');
  clearInterval(tickTimer);
  const tick = () => { const sec = Math.floor((Date.now()-run.startedAt)/1000); $('elapsed').textContent = `${Math.floor(sec/60)}:${String(sec%60).padStart(2,'0')} elapsed`; };
  tick(); tickTimer = setInterval(tick,1000); monitor();
}

form.addEventListener('submit', async event => {
  event.preventDefault(); if (busy || uploading || !ready || !form.reportValidity()) return;
  clearError(); busy = true; updateGenerate();
  try {
    if ($('randomize').checked) $('seed').value = randomSeed();
    const settings = validateSettings(readForm()); saveLocal();
    const compiled = compileWorkflow(graph, settings, schema);
    const run = {settings:{...settings}, startedAt:Date.now(), workflow:compiled.workflow, prompt:compiled.prompt};
    $('job-panel').hidden = false; $('job-state').textContent = 'Submitting'; $('job-detail').textContent = 'Sending your image to ComfyUI…';
    $('progress').removeAttribute('value'); $('cancel').hidden = true;
    // No automatic retries: a failed response may still mean the job was accepted.
    const response = await post('/prompt', {prompt:compiled.prompt, client_id:clientId,
      extra_data:{extra_pnginfo:{workflow:compiled.workflow}, moss_studio:{version:'1.2.0', settings}}});
    if (!response.prompt_id) throw new Error('ComfyUI returned no job ID. Check its queue before submitting again.');
    run.prompt_id = response.prompt_id;
    persist(sessionStorage,JOB,run);
    persist(localStorage,PENDING,{prompt_id:run.prompt_id,settings,startedAt:run.startedAt});
    track(run);
  } catch (error) {
    busy = false; updateGenerate();
    $('job-state').textContent = 'Submission not confirmed';
    $('job-detail').textContent = 'Open ComfyUI and check its queue before trying again.';
    showError(error);
  }
});
$('cancel').onclick = async () => {
  if (!active) return;
  $('cancel').disabled = true;
  try { await post('/moss-studio/cancel', {prompt_id:active.prompt_id}); $('job-detail').textContent = 'Cancel requested. Waiting for ComfyUI to confirm…'; }
  catch (error) { showError(error); }
  finally { $('cancel').disabled = false; }
};
form.addEventListener('input', event => { if (['size','source-file'].includes(event.target.id)) return; updateSize(); saveLocal(); updateMode(); revalidate(); });
form.addEventListener('change', event => { if (['size','source-file'].includes(event.target.id)) return; updateSize(); saveLocal(); updateMode(); revalidate(); });
$('size').addEventListener('change', () => {
  if ($('size').value !== 'custom') {
    const [w,h] = $('size').value.split(','); $('width').value = w; $('height').value = h;
    updateSize(); saveLocal(); updateMode(); revalidate();
  }
});
$('new-seed').onclick = () => { $('seed').value = randomSeed(); saveLocal(); revalidate(); };
$('original-prompt').onclick = () => { $('prompt').value = original.prompt; saveLocal(); revalidate(); };
$('restore').onclick = () => {
  applyState(original); $('randomize').checked = false; saveLocal(); checkConnection();
};
function useSettings(settings, randomize) {
  applyState(resolveModels(settings));
  $('randomize').checked = randomize;
  saveLocal();
  clearError();
  revalidate();
  updateGenerate();
}
for (const key of Object.keys(presets)) {
  $(key).onclick = () => {
    const next = applyPreset(readForm(),key);
    useSettings(next,$('randomize').checked);
  };
}
function sourceDescriptor(name) {
  const parts = name.replaceAll('\\','/').split('/');
  return {type:'input',filename:parts.pop(),subfolder:parts.join('/')};
}
async function imageBlob(image) {
  const response = await fetch(imageURL(image),{cache:'no-store',signal:AbortSignal.timeout(120000)});
  if (!response.ok) throw new Error('Image unavailable. Check the file in your ComfyUI input or output folder.');
  const blob = await response.blob();
  if (!/^image\/(png|jpeg|webp)$/.test(blob.type)) throw new Error('Expected a PNG, JPEG or WebP image.');
  return blob;
}
$('portable').onclick = async () => {
  if (exporting || uploading) return;
  exporting = true; updateGenerate(); clearError();
  const button = $('portable'), label = button.textContent;
  try {
    button.textContent = 'Packing source image…';
    const doc = project(validateSettings(readForm()));
    const source = await imageBlob(sourceDescriptor(doc.settings.source_image));
    downloadJSON('MOSS-Studio-Portable.json', await portableProject(doc,source));
  } catch (error) { showError(error); }
  finally { exporting=false; button.textContent=label; updateGenerate(); }
};
$('batch-zip').onclick = async () => {
  if (zipping || !result) return;
  zipping = true; clearError();
  const button=$('batch-zip'), label=button.textContent, images=result.images.slice();
  button.disabled = true;
  try {
    button.textContent='Preparing ZIP…';
    const zip=await batchZip(images,imageBlob,(done,total) => {
      button.textContent=`Packing ${done} / ${total}`;
    });
    downloadBlob('MOSS-Studio-Batch.zip',zip);
  } catch(error) { showError(error); }
  finally { button.textContent=label; button.disabled=false; zipping=false; }
};
$('save-project').onclick = () => {
  try { downloadJSON('MOSS-Studio-Project.json',project(validateSettings(readForm()))); }
  catch (error) { showError(error); }
};
$('load-project').onclick = () => $('project-file').click();
$('project-file').onchange = async event => {
  const file = event.target.files[0]; if (!file || uploading) return;
  try {
    if (file.size > SOURCE_MAX * 1.5) throw new Error('Choose a Studio project or compatible workflow up to 48 MiB.');
    const data = JSON.parse(await file.text());
    const doc = data?.format === 'moss-studio-project' ? readProject(data,graph)
      : {settings:importWorkflow(data,graph),randomize:false};
    if (doc.source) {
      if (!globalThis.confirm('Restore this project and upload its embedded source image to the current ComfyUI server?')) return;
      await changeSource(() => doc.source,doc);
    } else {
      useSettings(doc.settings,doc.randomize);
      $('upload-status').textContent = doc.settings.source_image ?
        'This project references a file in ComfyUI/input. Choose it again if it is missing.' :
        'PNG, JPEG or WebP · up to 32 MiB';
      await checkConnection();
    }
  } catch (error) { showError(error); }
  finally { event.target.value = ''; }
};

$('save-result-project').onclick = () => downloadJSON('MOSS-Studio-Result-Project.json', project(result.run.settings, result.run));
$('export-workflow').onclick = () => downloadJSON('MOSS-Studio-Result-Workflow.json', result.run.workflow || patchGraph(graph,result.run.settings));
$('export-details').onclick = () => downloadJSON('MOSS-Studio-Technical-Details.json', {
  version:1, prompt_id:result.run.prompt_id, settings:result.run.settings,
  api_prompt:result.run.prompt, history:result.item
});
$('recheck').onclick = checkConnection;
async function changeSource(getFile,doc) {
  if (uploading || checking) return;
  uploading = true; updateGenerate(); clearError();
  $('source-file').disabled = true;
  $('remove-source').disabled = true;
  $('upload-status').textContent = 'Preparing source…';
  try {
    const file = await getFile();
    validateSource(file);
    const extension = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[file.type];
    const bitmap = await createImageBitmap(file,{imageOrientation:'from-image'});
    const width = bitmap.width, height = bitmap.height; bitmap.close();
    const data = new FormData();
    data.append('image',file,`moss-studio-${uniqueID()}.${extension}`);
    data.append('type','input'); data.append('overwrite','false');
    $('upload-status').textContent = 'Uploading to your ComfyUI server…';
    const uploaded=await request('/upload/image',{method:'POST',body:data,signal:AbortSignal.timeout(120000)});
    if (!uploaded.name || typeof uploaded.name !== 'string') throw new Error('ComfyUI did not return an image filename.');
    const name=uploaded.subfolder ? uploaded.subfolder+'/'+uploaded.name : uploaded.name;
    Object.assign(schema,await request('/object_info/LoadImage'));
    useSettings({...(doc?.settings || readForm()),mode:'img2img',source_image:name,source_width:width,source_height:height},
      doc?.randomize ?? $('randomize').checked);
    $('upload-status').textContent=`Uploaded · ${width} × ${height}. Preview shows the selected fit.`;
    $('source-panel').scrollIntoView?.({block:'nearest'});
  } catch (error) { $('upload-status').textContent='Upload failed. Try choosing the source again.'; showError(error); }
  finally { uploading=false; $('source-file').disabled=false; $('remove-source').disabled=false; updateGenerate(); }
}
$('source-file').onchange = async event => {
  const file=event.target.files[0];
  if (file) await changeSource(() => file);
  event.target.value='';
};
$('use-source').onclick = () => {
  if (!result?.images[selected]) return;
  const image=result.images[selected];
  return changeSource(() => imageBlob(image));
};

$('remove-source').onclick=()=>{
  state.source_image='';state.source_width=0;state.source_height=0;$('source_image').value='';
  $('upload-status').textContent='Source removed from this project. The uploaded file remains in ComfyUI/input.';
  saveLocal();updateMode();revalidate();
};
$('source-ratio').onclick=()=>{
  if(!state.source_width || !state.source_height) return;
  const area=Number($('width').value)*Number($('height').value) || 768*768;
  const scale=Math.sqrt(area/(state.source_width*state.source_height));
  $('width').value=Math.max(16,Math.round(state.source_width*scale/16)*16);
  $('height').value=Math.max(16,Math.round(state.source_height*scale/16)*16);
  updateSize();saveLocal();updateMode();revalidate();
};
$('source-preview').onerror=()=>{
  if($('source_image').value) showError('The uploaded source image could not be loaded. It may be missing from ComfyUI/input. Choose the source file again before generating.');
};
$('expand').onclick = () => $('lightbox').showModal();
$('close-lightbox').onclick = () => $('lightbox').close();
$('lightbox').onclick = event => { if (event.target === $('lightbox')) $('lightbox').close(); };
$('result-image').onerror = () => showError('The saved image could not be loaded. It may have been moved or deleted from ComfyUI/output.');
$('comfy-link').href = apiPath('/') || '/';

function setTheme(value) {
  const theme = value === 'light' ? 'light' : 'dark';
  document.documentElement?.setAttribute('data-theme',theme);
  $('theme').textContent = theme === 'light' ? 'Dark theme' : 'Light theme';
  $('theme').setAttribute('aria-pressed',String(theme === 'light'));
}
function openRun(run,images) {
  const settings=validateSettings({...original,...run.settings});
  let workflow = patchGraph(graph,settings), prompt;
  if (settings.mode==='img2img') workflow=imageToImageGraph(workflow,settings);
  try { prompt=compileWorkflow(graph,settings,schema).prompt; } catch { /* The local model list may have changed. */ }
  clearError(); showResult({images},{...run,settings,workflow,prompt});
  $('canvas').scrollIntoView?.({block:'nearest'});
}
function shortcuts(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || document.querySelector('dialog[open]')) return;
  const key=event.key.toLowerCase(), mod=event.ctrlKey || event.metaKey;

  if (mod && !event.shiftKey && ['enter','s','o'].includes(key)) {
    event.preventDefault();
    if (event.repeat) return;
    if (key==='enter') { if (!$('generate').disabled) form.requestSubmit(); }
    else $(key==='s' ? 'save-project' : 'load-project').click();
    return;
  }
  if (mod || event.shiftKey || event.target.closest('input,textarea,select,[contenteditable]')) return;
  if (key==='/') { event.preventDefault(); $('prompt').focus(); }
  else if (result?.images.length>1 && ['arrowleft','arrowright'].includes(key)) {
    event.preventDefault();
    const count=result.images.length;
    selectImage((selected+(key==='arrowright'?1:-1)+count)%count);
  }
}
async function init() {
  updateGenerate();
  try {
    setTheme(stored(localStorage,THEME));
    $('theme').onclick=()=>{
      const preference=$('theme').getAttribute('aria-pressed')==='true'?'dark':'light';
      setTheme(preference); persist(localStorage,THEME,preference);
    };
    graph=await request('/moss-studio/workflow.json'); original=defaults(graph);
    library=createLibrary({imageURL,readForm,openRun,showError,storage:localStorage,
      applySettings: value=>{
        if (uploading || checking) throw new Error('Wait for the current check or upload to finish.');
        if (Object.hasOwn(value,'seed')) {
          useSettings(validateSettings({...original,...value}),false);
          $('model').scrollIntoView?.({block:'nearest'});
        } else {
          useSettings({...readForm(),...value},$('randomize').checked);
          $('prompt').focus();
        }
      }});
    const saved=stored(localStorage,STORE);
    applyState(saved?.settings || {...original,width:768,height:768});
    $('randomize').checked=Boolean(saved?.randomize);
    await checkConnection();
    try { connectSocket(); } catch { /* Job status also works over HTTP. */ }
    document.addEventListener?.('keydown',shortcuts);
    globalThis.addEventListener?.('storage',event=>library?.refresh(event.key));
    const tab=stored(sessionStorage,JOB), pending=stored(localStorage,PENDING);
    const run=tab && !tab.completed ? tab : pending || tab;
    if (run?.prompt_id && run.settings) {
      if (!run.workflow) {
        try { Object.assign(run,compileWorkflow(graph,run.settings,schema)); }
        catch {
          run.workflow=patchGraph(graph, run.settings);
          if (run.settings.mode==='img2img') run.workflow=imageToImageGraph(run.workflow,run.settings);
        }
      }
      track(run);
    }
  } catch(error) {
    setConnection(false,'Could not open Studio'); notice('Could not open Studio. Restart ComfyUI and reload this page.',true); showError(error);
  }
}

init();
