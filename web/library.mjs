// Studio's local library stores prompt text, settings and ComfyUI output references.
// Never persist a workflow, uploaded image, output bytes or server history payload.
import { projectKeys } from './workflow.mjs';

const HISTORY = 'moss-studio.history.v1';
const PROMPTS = 'moss-studio.prompts.v1';
export const historyLimit = 30;
const text = value => typeof value === 'string';
const positive = n => Number.isSafeInteger(n) && n > 0;
const cleanPath = path => text(path) && !/[\x00-\x1f:]/.test(path) &&
  path.split(/[\\/]/).every(part => part && part !== '..' && part !== '.');

function outputRef(image) {
  if (!image || (image.type && image.type !== 'output') ||
      !cleanPath(image.filename) || /[\\/]/.test(image.filename) ||
      (image.subfolder && !cleanPath(image.subfolder))) return null;
  return {filename:image.filename, subfolder:image.subfolder || '', type:'output'};
}

export function historyRecord(run, images) {
  const s = run?.settings;
  if (!text(run?.prompt_id) || !run.prompt_id || !Number.isFinite(run.startedAt) ||
      !Number.isFinite(new Date(run.startedAt).getTime()) || !text(s?.prompt) ||
      !text(s.negative) || !positive(s.width) || !positive(s.height) ||
      !Number.isSafeInteger(s.seed) || !Array.isArray(images) || !images.length) return null;
  const refs = images.map(outputRef);
  if (refs.includes(null)) return null;
  const settings = Object.fromEntries(projectKeys.filter(k => Object.hasOwn(s,k)).map(k => [k,s[k]]));
  if (!Object.values(settings).every(v => text(v) || Number.isFinite(v)) ||
      (settings.source_image && !cleanPath(settings.source_image))) return null;
  return {run:{prompt_id:run.prompt_id, startedAt:run.startedAt, settings}, images:refs};
}

export function addRun(rows, entry) {
  return [entry, ...rows.filter(row => row.run.prompt_id !== entry.run.prompt_id)].slice(0, historyLimit);
}

function promptPair(pair) {
  if (!text(pair?.name) || !pair.name.trim() || pair.name.length > 80 ||
      !text(pair.prompt) || !pair.prompt.trim() || !text(pair.negative)) return null;
  return {name:pair.name.trim(), prompt:pair.prompt, negative:pair.negative};
}

export function savePair(rows, name, settings, oldName) {
  const pair = promptPair({name, prompt:settings.prompt, negative:settings.negative});
  if (!pair) throw new Error('Enter a name of up to 80 characters and a positive prompt.');
  if (rows.some(p => p.name !== oldName && p.name.toLowerCase() === pair.name.toLowerCase()))
    throw new Error('A prompt already uses this name. Choose another name.');
  return [pair, ...rows.filter(p => p.name !== oldName)];
}

export function readLibrary(storage, key) {
  const rows = JSON.parse(storage.getItem(key) || '[]');
  if (!Array.isArray(rows)) throw new Error('Invalid library data.');
  return key === HISTORY
    ? rows.slice(0,historyLimit).map(item => historyRecord(item?.run,item?.images)).filter(Boolean)
    : rows.map(promptPair).filter(Boolean);
}

function element(tag, cls, content) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(label, onClick, cls) {
  const node = element('button', cls, label);
  node.type = 'button';
  node.onclick = onClick;
  return node;
}

function setupComparison(slot, imageURL) {
  let current, pinned;
  slot.innerHTML = `
    <button type="button" id="compare-pin">Pin as A</button>
    <button type="button" id="compare-open" disabled>Compare A/B</button>
    <button type="button" id="compare-clear" hidden>Unpin</button>
    <span id="compare-hint" role="status"></span>`;
  const dialog = element('dialog');
  dialog.id = 'compare-dialog';
  dialog.setAttribute('aria-labelledby','compare-heading');
  dialog.innerHTML = `
    <header><h2 id="compare-heading">Compare images</h2><button type="button" id="compare-close">Close</button></header>
    <div id="compare-stage">
      <img id="compare-b" alt="Current image B">
      <img id="compare-a" alt="Pinned image A">
      <div class="compare-divider" aria-hidden="true"></div>
    </div>
    <div class="compare-captions"><span></span><span></span></div>
    <label for="compare-range">Drag the divider or use the arrow keys</label>
    <input type="range" id="compare-range" min="0" max="100" value="50" aria-label="Share of pinned image A">
    <p class="hint" role="status"></p>`;
  document.body.append(dialog);
  const pin = slot.querySelector('#compare-pin'), clear = slot.querySelector('#compare-clear');
  const hint = slot.querySelector('#compare-hint'), compare = slot.querySelector('#compare-open');
  const stage = dialog.querySelector('#compare-stage'), slider = dialog.querySelector('#compare-range');
  const a = dialog.querySelector('#compare-a'), b = dialog.querySelector('#compare-b');
  const captions = dialog.querySelectorAll('.compare-captions span');
  const status = dialog.querySelector('[role="status"]');

  function sync() {
    const same = pinned && current && imageURL(pinned) === imageURL(current);
    pin.disabled = !current || Boolean(same);
    pin.textContent = same ? 'Pinned as A' : pinned ? 'Replace A' : 'Pin as A';
    clear.hidden = !pinned;
    compare.disabled = !pinned || !current || Boolean(same);
    hint.textContent = !pinned ? '' : same ? 'Choose another result for B.' : 'A · ' + pinned.filename;
  }
  pin.onclick = () => { pinned = current; sync(); };
  clear.onclick = () => { pinned = null; sync(); pin.focus(); };
  slider.oninput = () => {
    stage.style.setProperty('--split', slider.value + '%');
    slider.setAttribute('aria-valuetext', 'A ' + slider.value + '%, B ' + (100-slider.value) + '%');
  };
  function drag(event) {
    const rect = stage.getBoundingClientRect();
    slider.value = Math.round(100 * (event.clientX - rect.left) / rect.width);
    slider.oninput();
  }
  stage.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    slider.focus({preventScroll:true});
    drag(event);
  };
  stage.onpointermove = event => { if (stage.hasPointerCapture(event.pointerId)) drag(event); };
  a.onerror = b.onerror = () => {
    if (dialog.open) status.textContent = 'An image is missing. Check the ComfyUI output folder and choose another pair.';
  };
  compare.onclick = () => {
    status.textContent = '';
    captions[0].textContent = 'A · ' + pinned.filename;
    captions[1].textContent = 'B · ' + current.filename;
    a.src = imageURL(pinned); b.src = imageURL(current);
    slider.value = 50;
    slider.oninput();
    dialog.showModal();
    slider.focus();
  };
  dialog.querySelector('#compare-close').onclick = () => dialog.close();
  dialog.onclose = () => { a.removeAttribute('src'); b.removeAttribute('src'); };
  return image => { current = outputRef(image); sync(); };
}

export function createLibrary({imageURL, readForm, applySettings, openRun, showError, storage}) {
  const prompts = document.getElementById('prompt-library');
  const history = document.getElementById('history-panel');
  const compare = document.getElementById('compare-tools');
  if (!prompts || !history || !compare || !document.body) return null;
  prompts.innerHTML = `
    <details id="library-prompts"><summary>Prompt library <span></span></summary>
      <p class="hint">Save both prompts in this browser.</p>
      <div class="library-row">
        <input id="library-name" type="text" maxlength="80" placeholder="Name this pair" autocomplete="off" aria-label="Prompt pair name">
        <button type="button" id="library-save">Save pair</button>
      </div>
      <div id="library-existing">
        <select id="library-choices" aria-label="Saved prompt pairs"></select>
        <div class="library-row">
          <button type="button" id="library-load">Load pair</button>
          <button type="button" id="library-rename" title="Use the name above">Rename</button>
          <button type="button" id="library-delete">Delete</button>
        </div>
      </div>
      <p class="hint" role="status"></p>
    </details>`;
  history.innerHTML = `
    <details id="library-history"><summary>Generation history <span></span></summary>
      <p class="hint">The last ${historyLimit} runs are stored in this browser with prompts, settings and filenames. Removing entries leaves the files in ComfyUI.</p>
      <p class="hint" role="status"></p>
      <ul id="history-list"></ul>
      <button type="button" id="history-clear">Clear history</button>
    </details>`;
  const select = setupComparison(compare,imageURL);
  const name = prompts.querySelector('#library-name'), choices = prompts.querySelector('#library-choices');
  const hint = prompts.querySelector('[role="status"]'), report = history.querySelector('[role="status"]');
  const list = history.querySelector('#history-list'), clear = history.querySelector('#history-clear');
  let pairs = [], runs = [];
  const safeRun = fn => () => { Promise.resolve().then(fn).catch(showError); };

  function write(key, rows, message) {
    try {
      if (rows.length) storage.setItem(key, JSON.stringify(rows));
      else storage.removeItem(key);
      message.textContent = '';
      return true;
    } catch {
      message.textContent = 'Browser storage unavailable or full. Changes were not saved.';
      return false;
    }
  }
  function renderPairs() {
    prompts.querySelector('summary span').textContent = pairs.length;
    prompts.querySelector('#library-existing').hidden = !pairs.length;
    choices.replaceChildren(...pairs.map(p => new Option(p.name,p.name)));
    name.value = choices.value;
  }
  function editPair(action) {
    try {
      const current = pairs[choices.selectedIndex];
      if (action !== 'save' && !current) return;
      if (action === 'delete' && !confirm('Delete this saved prompt pair from this browser?')) return;
      const updated = action === 'delete' ? pairs.filter(p => p !== current) :
        action === 'rename' ? savePair(pairs,name.value,current,current.name) : savePair(pairs,name.value,readForm());
      if (!write(PROMPTS,updated,hint)) return;
      pairs = updated;
      renderPairs();
      hint.textContent = action === 'delete' ? 'Pair deleted.' : action === 'save' ? 'Pair saved.' : 'Pair renamed.';
    } catch (error) { hint.textContent = error.message; }
  }
  choices.onchange = () => { name.value = choices.value; hint.textContent = ''; };
  name.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      editPair('save');
    }
  };
  for (const action of ['save','rename','delete'])
    prompts.querySelector('#library-'+action).onclick = () => editPair(action);
  prompts.querySelector('#library-load').onclick = safeRun(async () => {
    const pair = pairs[choices.selectedIndex];
    if (!pair) return;
    await applySettings({prompt:pair.prompt, negative:pair.negative});
    hint.textContent = 'Both prompts loaded.';
  });

  function renderHistory() {
    history.querySelector('summary span').textContent = runs.length;
    clear.hidden = !runs.length;
    list.replaceChildren();
    if (!runs.length) list.append(element('li','hint','Completed runs will appear here.'));
    for (const entry of runs) {
      const {run,images} = entry, s = run.settings;
      const item = element('li','history-entry');
      const view = button('',safeRun(() => openRun(run,images)),'history-view');
      const thumb = element('img');
      thumb.alt = '';
      thumb.loading = 'lazy';
      thumb.decoding = 'async';
      thumb.onerror = () => { thumb.replaceWith(element('span','history-missing','Missing image')); };
      thumb.src = imageURL(images[0]);
      view.append(thumb,element('span','',images.length === 1 ? 'View' : 'View ' + images.length));
      const info = element('div','history-info');
      info.append(element('small','',new Date(run.startedAt).toLocaleString()),
        element('p','',s.prompt), element('small','',`${s.width} × ${s.height} · Seed ${s.seed}`));
      const actions = element('div','library-row');
      actions.append(button('Reuse settings',safeRun(() => applySettings({...s})),'history-apply'),
        button('Remove',() => updateHistory(runs.filter(r => r !== entry)),'history-remove'));
      info.append(actions);
      item.append(view,info);
      list.append(item);
    }
  }
  function updateHistory(rows) {
    if (write(HISTORY,rows,report)) { runs = rows; renderHistory(); }
  }
  clear.onclick = () => {
    if (confirm('Remove all generation history entries in this browser? The files in ComfyUI will remain.')) updateHistory([]);
  };
  function refresh(key) {
    if (!key || key === PROMPTS) {
      try { pairs = readLibrary(storage,PROMPTS); }
      catch { hint.textContent = 'Saved prompt pairs are unavailable in this browser.'; }
      renderPairs();
    }
    if (!key || key === HISTORY) {
      try { runs = readLibrary(storage,HISTORY); }
      catch { report.textContent = 'Generation history is unavailable in this browser.'; }
      renderHistory();
    }
  }
  function remember(run,images) {
    const entry = historyRecord(run,images);
    if (!entry) { report.textContent = 'This run could not be added to history.'; return; }
    try { runs = readLibrary(storage,HISTORY); } catch { /* Keep any entries already displayed. */ }
    updateHistory(addRun(runs,entry));
  }
  refresh();
  return {remember,select,refresh};
}
