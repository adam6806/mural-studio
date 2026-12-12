import { opening, TRAVEL_LIMITS, TRAVEL_CONTROL_API, PRINT_REFERENCE_CONTROL_API, TRAVEL_RATE_CONTROL_API, HIGH_TRAVEL_RATE_CONTROL_API, COLOR_CONTROL_API, CMYK_INKS, MARKER_PALETTE_CONTROL_API } from './drawing.mjs';
import { keyboardControls } from './keyboard.mjs';
import { savePrint } from './storage.mjs';

const dialog = document.querySelector('#modal');
const content = document.querySelector('#modal-content');
const connectionButton = document.querySelector('#connection');
const controlsTab = document.querySelector('#bot-controls');
const storageTab = document.querySelector('#bot-storage');
const liveTab = document.querySelector('#live-nav');

let host = localStorage.getItem('mural-studio-bot') || 'mural.local';
let state = null;
let running = false;
let checking = false;
let checkingLiveTab = false;
let verifying = true;
const markerAngles = new Map();

async function send(action, data = {}, progress) {
  const headers = { 'Content-Type': 'application/json' };
  if (progress) headers.Accept = 'application/x-ndjson';
  const response = await fetch('/api/bot', {
    method: 'POST', headers,
    keepalive: action === 'manual-stop' || action === 'jog-stop',
    body: JSON.stringify({ host, ...data, action }),
  });
  if (progress && response.ok && response.headers.get('content-type')?.includes('application/x-ndjson')) {
    let pending = '', result;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.progress) progress(event.progress);
        if (event.result) result = event.result;
      }
    }
    if (!result) throw new Error('The bot did not confirm the upload.');
    return result;
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The bot did not accept this command.');
  return result;
}

function showConnection() {
  const wasConnected = verifying && sessionStorage.getItem('mural-studio-online') === host;
  if (state) sessionStorage.setItem('mural-studio-online', host);
  else if (!verifying) sessionStorage.removeItem('mural-studio-online');
  const text = running ? 'Drawing underway' : state || wasConnected ? 'Bot connected' : verifying ? 'Checking bot…' : 'Bot offline';
  connectionButton.lastChild.textContent = text;
  connectionButton.classList.toggle('online', Boolean(state || wasConnected));
  connectionButton.title = verifying ? 'Checking the saved bot connection' : '';
  controlsTab.hidden = storageTab.hidden = !state || running;
  refreshLiveTab();
  document.dispatchEvent(new Event('botstate'));
}

async function refreshLiveTab() {
  if (!running || !(state?.controlApi >= 6)) {
    liveTab.hidden = true;
    return;
  }
  const target = host;
  if (liveTab.dataset.host !== target) liveTab.hidden = true;
  if (!liveTab.hidden || checkingLiveTab) return;
  checkingLiveTab = true;
  try {
    const sample = await printProgress(target);
    if (target === host && running && state?.controlApi >= 6 && sample.state === 'drawing' && sample.job) {
      liveTab.dataset.host = target;
      liveTab.hidden = false;
    }
  } catch {
    // The normal connection check retries after a temporary disconnect.
  } finally {
    checkingLiveTab = false;
  }
}

async function detect() {
  if (checking) return;
  checking = true;
  const target = host;
  try {
    const result = await send('state');
    if (target === host) { state = result; running = result.phase === 'Drawing'; }
  } catch {
    if (target === host) state = null;
  } finally {
    checking = false;
    verifying = false;
    showConnection();
  }
}

export const printProgress = target => send('print-progress', { host: target });
export const stopPrint = (target, job) => send('stop-print', { host: target, job });
export const printMarker = (target, job, ink, angle, resume) => send('print-marker', { host: target, job, ink, angle, resume });
export const botHost = () => host;
export const canPrintMarkerPalette = () => state?.controlApi >= MARKER_PALETTE_CONTROL_API;

export function canOpenPrint() {
  return Boolean(state && !running && ['SetTopDistance', 'SvgSelect', 'RetractBelts', 'ExtendToHome', 'PenCalibration', 'BeginDrawing'].includes(state.phase));
}

export function botPulleyDiameter() {
  const diameter = state?.pulleyDiameter;
  if (Number.isFinite(diameter) && diameter > 0) return diameter;
}

export function modal(markup) {
  content.innerHTML = markup;
  if (!dialog.open) dialog.showModal();
  for (const button of content.querySelectorAll('[data-close]')) button.addEventListener('click', () => dialog.close());
  return content;
}

export function closeModal() { dialog.close(); }

function connection() {
  const page = modal(`<form><div class="modal-head"><h2 id="modal-title">Bot connection</h2><button type="button" data-close aria-label="Close">×</button></div>
    <p>Connect this computer to the same Wi-Fi as the bot, or to the bot’s hotspot.</p>
    <label class="field">Bot hostname or IP address<input name="host" required maxlength="220"></label>
    <p data-status class="muted" aria-live="polite"></p><div class="modal-actions"><button type="submit" class="primary">Connect</button></div></form>`);
  const form = page.querySelector('form');
  const input = form.elements.host;
  const button = form.querySelector('button[type=submit]');
  const status = page.querySelector('[data-status]');
  const address = () => input.value.trim();
  const currentAddress = () => state && address().toLowerCase() === host.toLowerCase();
  let connecting = false;
  let errorMessage = '';

  function updateDialog() {
    button.textContent = currentAddress() ? 'Done' : 'Connect';
    button.disabled = connecting || !address();
    const message = connecting ? 'Checking the bot…' : errorMessage ||
      (state ? `${currentAddress() ? 'Connected' : 'Currently connected'} to ${host}.` : verifying ? 'Checking the bot…' : 'Bot offline.');
    if (status.textContent !== message) status.textContent = message;
  }

  input.value = host;
  updateDialog();
  input.addEventListener('input', () => {
    errorMessage = '';
    updateDialog();
  });
  document.addEventListener('botstate', updateDialog, { signal: modalSignal() });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (currentAddress()) { closeModal(); return; }
    const target = address();
    if (connecting || !target) return;
    connecting = input.disabled = true;
    errorMessage = '';
    updateDialog();
    try {
      const result = await send('state', { host: target });
      host = target;
      localStorage.setItem('mural-studio-bot', host);
      state = result;
      running = result.phase === 'Drawing';
      verifying = false;
      showConnection();
    } catch (error) {
      errorMessage = error.message;
    } finally {
      connecting = input.disabled = false;
      updateDialog();
    }
  });
}

export function initializeBot() {
  connectionButton.addEventListener('click', connection);
  showConnection();
  detect();
  setInterval(detect, 8000);
}

function beltRows(noun, retract, extend) {
  return `<div class="motor-controls">${[['l', 'Left'], ['r', 'Right']].map(([side, label]) => `<fieldset class="motor-row">
    <legend>${label} ${noun}</legend>
    <button type="button" data-side="${side}" data-direction="in" aria-pressed="false">${retract}</button>
    <button type="button" data-side="${side}" data-direction="stop">Stop</button>
    <button type="button" data-side="${side}" data-direction="out" aria-pressed="false">${extend}</button>
  </fieldset>`).join('')}</div>`;
}

function beltControls(view, getHost, status, signal, change = () => {}) {
  const buttons = [...view.querySelectorAll('[data-direction]')];
  const moving = new Map();
  const stopping = new Map();
  let enabled = true;

  function refresh() {
    for (const button of buttons) {
      const { side, direction } = button.dataset;
      button.disabled = !enabled || stopping.has(side);
      if (direction !== 'stop') button.setAttribute('aria-pressed', String(moving.get(side)?.direction === direction));
    }
    change(moving.size > 0 || stopping.size > 0);
  }

  function stop(side, force = false) {
    if (stopping.has(side)) return stopping.get(side);
    const move = moving.get(side);
    if (!move && !force) return Promise.resolve(true);
    clearInterval(move?.timer);
    moving.delete(side);
    const response = send('manual-stop', { host: move?.host ?? getHost(), side, token: move?.token })
      .then(result => {
        if (!result.stopped) throw new Error('Stop unconfirmed');
        status.textContent = `${side === 'l' ? 'Left' : 'Right'} motor stopped.`;
        return true;
      }).catch(() => {
        status.textContent = 'The stop could not be confirmed. Check the bot before continuing.';
        return false;
      }).finally(() => { stopping.delete(side); refresh(); });
    stopping.set(side, response);
    refresh();
    return response;
  }

  async function toggle(side, direction) {
    if (!enabled || stopping.has(side)) return;
    status.textContent = '';
    if (direction === 'stop') { await stop(side, true); return; }
    const previous = moving.get(side);
    if (previous && (!await stop(side) || previous.direction === direction)) return;
    if (signal.aborted || !enabled || moving.has(side)) return;
    const token = crypto.randomUUID();
    const target = getHost();
    const move = { token, direction, host: target };
    const options = { host: target, side, token };
    const label = side === 'l' ? 'Left' : 'Right';
    moving.set(side, move);
    status.textContent = `Starting the ${label.toLowerCase()} motor…`;
    refresh();
    move.timer = setInterval(() => {
      send('manual-hold', options).catch(async error => {
        if (!move.acknowledged || moving.get(side) !== move) return;
        if (await stop(side)) status.textContent = error.message;
      });
    }, 420);
    try {
      const result = await send('manual-start', { ...options, direction });
      if (moving.get(side) !== move) {
        if (result.moving) await send('manual-stop', options);
        return;
      }
      if (!result.moving) throw new Error('The motor did not start. Try the direction button again.');
      move.acknowledged = true;
      status.textContent = `${label} motor ${direction === 'in' ? 'retracting' : 'extending'}.`;
    } catch (error) {
      if (moving.get(side) === move && await stop(side)) status.textContent = error.message;
    }
  }

  const stopAll = () => { for (const side of moving.keys()) stop(side); };
  for (const button of buttons) button.addEventListener('click', () => toggle(button.dataset.side, button.dataset.direction));
  signal.addEventListener('abort', stopAll);
  window.addEventListener('pagehide', stopAll, { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopAll(); }, { signal });
  refresh();
  return active => {
    enabled = active;
    if (!active) stopAll();
    refresh();
  };
}

export function showBotControls(main, signal, getWalls) {
  let target = host;
  const view = document.createElement('section');
  view.className = 'overview bot-page';
  view.innerHTML = `<div class="heading-row"><div><h1>Bot Controls</h1><p class="muted">Move the belts and set the marker angle.</p></div></div>
    <div class="bot-page-content"><section class="bot-card"><h2>Belt motors</h2>
      <p class="muted">In pulls the belt toward its pin. Out feeds it away. Click the active direction again or press Stop to stop that motor.</p>
      ${beltRows('motor', 'In', 'Out')}</section>
      <section class="bot-card"><h2>Marker</h2><div class="field"><label for="manual-angle">Marker servo angle</label><output for="manual-angle" id="manual-angle-value"></output><input id="manual-angle" type="range" min="0" max="180" step="1"></div>
        <div id="saved-marker-angles" hidden><p class="muted" data-angles></p><div class="bot-actions"><button type="button" data-save-angle="up">Save as pen up</button><button type="button" data-save-angle="down">Save as pen down</button></div></div></section>
      <section class="bot-card" id="keyboard-driving" hidden><h2>Keyboard driving</h2>
        <label class="field">Wall setup<select></select></label>
        <p class="muted">Center the bot with both belts at roughly 45° to set an estimated position, or use the known position after homing on this wall.</p>
        <div class="bot-actions"><button type="button" data-origin="estimate">Set 45° position</button><button type="button" data-origin="current">Use homed position</button>
          <button type="button" data-return-position title="Raise the marker before returning to the saved position" hidden>Return to 45°</button></div>
        <div class="keyboard-pad" tabindex="-1" data-keyboard-pad>Focus here to drive with the arrow keys. Press Space to toggle the marker.</div>
        <p data-position-label class="muted" role="status"></p></section>
      <p id="manual-phase" class="muted"></p><p id="manual-status" role="status" aria-live="polite"></p></div>`;
  main.replaceChildren(view);
  const status = view.querySelector('#manual-status');
  const message = view.querySelector('#manual-phase');
  const slider = view.querySelector('#manual-angle');
  const output = view.querySelector('#manual-angle-value');
  const anglePanel = view.querySelector('#saved-marker-angles');
  const angleButtons = [...anglePanel.querySelectorAll('button')];
  const enableBelts = beltControls(view, () => target, status, signal);
  const enableKeyboard = keyboardControls(view, { send, getWalls, getHost: () => target, signal,
    report: text => { status.textContent = text; }, onPenChange: () => readAngles() });
  let setting = false;
  let reading = false;
  let angles;
  slider.value = markerAngles.get(target) ?? 70;
  output.value = `${slider.value}°`;

  function refresh() {
    if (signal.aborted) return;
    if (target !== host) {
      enableBelts(false);
      enableKeyboard(false);
      target = host;
      angles = undefined;
      slider.value = markerAngles.get(target) ?? 70;
      output.value = `${slider.value}°`;
    }
    const phase = !running ? state?.phase : null;
    const modern = Boolean(phase && state.controlApi >= 2);
    const motors = modern || phase === 'SetTopDistance' || phase === 'RetractBelts';
    const servo = modern ? !state.moving : phase === 'SetTopDistance' || phase === 'PenCalibration';
    enableBelts(motors);
    enableKeyboard(modern, modern && state.controlApi >= 5);
    slider.disabled = !servo || setting;
    anglePanel.hidden = !modern;
    anglePanel.querySelector('[data-angles]').textContent = angles ?
      `Pen up ${angles.upAngle}° · Pen down ${angles.downAngle >= 0 ? `${angles.downAngle}°` : 'unset'}` : 'Reading marker calibration…';
    angleButtons.forEach(button => { button.disabled = !servo || setting || !angles; });
    if (modern && !angles && !reading) readAngles();
    message.textContent = !phase ? (verifying ? 'Checking the bot…' : 'The bot is offline.') : motors && servo ? '' :
      modern ? 'Wait for movement to stop before adjusting the marker.' : motors ? 'The marker servo is available during pen calibration.' :
      servo ? 'Individual belt controls are unavailable during pen calibration.' : 'Manual controls are unavailable during this setup step.';
  }

  async function readAngles() {
    if (reading) return;
    const address = target;
    reading = true;
    try {
      const result = await send('manual-state', { host: address });
      if (signal.aborted || target !== address) return;
      angles = result;
      if (!setting) {
        markerAngles.set(address, result.servoAngle);
        slider.value = result.servoAngle;
        output.value = `${slider.value}°`;
      }
      refresh();
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally { reading = false; }
  }

  for (const button of angleButtons) button.addEventListener('click', async () => {
    const address = target;
    const angle = markerAngles.get(address);
    const isUp = button.dataset.saveAngle === 'up';
    const up = isUp ? angle : angles.upAngle;
    const down = isUp ? angles.downAngle : angle;
    setting = true;
    refresh();
    try {
      await send('pen-angles', { host: address, up, down });
      if (signal.aborted || address !== target) return;
      angles = { ...angles, upAngle: up, downAngle: down };
      status.textContent = `Saved ${angle}° as pen ${button.dataset.saveAngle}.`;
    } catch (error) { status.textContent = error.message; }
    finally { setting = false; refresh(); }
  });

  slider.addEventListener('input', () => { output.value = `${slider.value}°`; });
  slider.addEventListener('change', async () => {
    const angle = Number(slider.value);
    const address = target;
    setting = true;
    refresh();
    try {
      await send('pen', { host: address, angle });
      markerAngles.set(address, angle);
      status.textContent = `Marker servo set to ${angle}°.`;
    } catch (error) {
      slider.value = markerAngles.get(target) ?? 70;
      output.value = `${slider.value}°`;
      status.textContent = error.message;
    } finally {
      setting = false;
      refresh();
    }
  });
  document.addEventListener('botstate', refresh, { signal });
  refresh();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'Unavailable';
  if (bytes < 1024) return `${bytes} B`;
  const size = bytes < 1024 ** 2 ? [bytes / 1024, 'KiB'] :
    bytes < 1024 ** 3 ? [bytes / 1024 ** 2, 'MiB'] : [bytes / 1024 ** 3, 'GiB'];
  return `${size[0].toLocaleString(undefined, { maximumFractionDigits: 1 })} ${size[1]}`;
}

export function showStorage(main, signal) {
  const view = document.createElement('section');
  view.className = 'overview bot-page';
  view.innerHTML = `<div class="heading-row"><div><h1>Storage</h1><p class="muted">SD card on the connected bot</p></div><button type="button" id="refresh-storage">Refresh</button></div>
    <div class="bot-page-content"><section class="bot-card"><h2>Card space</h2>
      <p id="storage-status" role="status"></p>
      <dl id="storage-space" class="storage-space" hidden><div><dt id="storage-free-label">Free</dt><dd id="storage-free"></dd></div>
        <div id="storage-capacity"><dt>Capacity</dt><dd id="storage-total"></dd></div></dl>
      <p id="storage-legacy" class="muted" hidden>This firmware reports space using a counter that wraps above 4 GiB and exposes the current drawing file only.</p></section>
    <section class="bot-card"><h2>Files</h2><div class="bot-actions"><button type="button" id="storage-parent" hidden>Up one folder</button><span id="storage-path"></span></div>
      <table class="storage-table"><thead><tr><th scope="col">Name</th><th scope="col">Size</th><th scope="col">Actions</th></tr></thead><tbody></tbody></table>
      <button type="button" id="storage-more" hidden>Load more</button></section></div>`;
  main.replaceChildren(view);
  const status = view.querySelector('#storage-status');
  const refresh = view.querySelector('#refresh-storage');
  const space = view.querySelector('#storage-space');
  const rows = view.querySelector('tbody');
  const more = view.querySelector('#storage-more');
  const parent = view.querySelector('#storage-parent');
  const pathLabel = view.querySelector('#storage-path');
  let folder = '/';
  let offset = 0;
  let loadedHost;
  let reading = false;

  function empty(message) {
    rows.replaceChildren();
    const cell = rows.insertRow().insertCell();
    cell.colSpan = 3;
    cell.textContent = message;
  }

  function updateButtons() {
    refresh.disabled = parent.disabled = more.disabled = reading || !state || running;
  }

  function updateStorage() {
    const connected = Boolean(state && !running);
    updateButtons();
    if (!connected) {
      loadedHost = undefined;
      space.hidden = parent.hidden = more.hidden = true;
      view.querySelector('#storage-legacy').hidden = true;
      pathLabel.textContent = '';
      status.textContent = verifying ? 'Checking the bot…' : 'The bot is offline.';
      empty('Connect the bot to read its storage.');
    } else if (loadedHost !== host) load('/');
  }

  function button(text, action) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = text;
    control.addEventListener('click', action);
    return control;
  }

  async function download(control, file, address) {
    if (!state || running || address !== host) return;
    control.disabled = true;
    try {
      let blob;
      if (file.path) {
        const response = await fetch('/api/bot', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'storage-download', host: address, path: file.path }) });
        if (!response.ok) throw new Error((await response.json()).error);
        blob = await response.blob();
      } else {
        blob = new Blob([await send('stored-job', { host: address })], { type: 'text/plain' });
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.path ? file.name : 'mural-commands.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { status.textContent = error.message; }
    finally { control.disabled = false; }
  }

  function confirmDelete(file, address) {
    if (!state || running || address !== host || reading) return;
    const page = modal(`<div class="modal-head"><h2 id="modal-title">Delete file?</h2><button type="button" data-close aria-label="Close">×</button></div>
      <p data-delete-path></p><p role="status"></p><div class="modal-actions"><button type="button" data-close>Cancel</button><button type="button" data-delete>Delete file</button></div>`);
    page.querySelector('[data-delete-path]').textContent = `Permanently remove ${file.path} from the bot’s SD card?`;
    const remove = page.querySelector('[data-delete]');
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        if (!state || running || address !== host) throw new Error('The bot is no longer connected.');
        await send('storage-delete', { host: address, path: file.path, confirm: file.path });
        if (!remove.isConnected || signal.aborted) return;
        closeModal();
        await load(folder);
      } catch (error) { page.querySelector('[role="status"]').textContent = error.message; }
      finally { remove.disabled = false; }
    });
  }

  function addFile(file, address) {
    const row = rows.insertRow();
    if (file.directory) row.insertCell().append(button(file.name, () => load(file.path)));
    else row.insertCell().textContent = file.name;
    row.insertCell().textContent = file.directory ? 'Folder' : formatBytes(Number(file.size));
    const actions = row.insertCell();
    if (file.directory) return;
    const controls = document.createElement('div');
    controls.className = 'bot-actions';
    controls.append(button('Download', event => download(event.currentTarget, file, address)));
    if (file.path) controls.append(button('Delete', () => confirmDelete(file, address)));
    actions.append(controls);
  }

  async function load(path, append = false) {
    if (reading || !state || running) return;
    const target = host;
    loadedHost = target;
    reading = true;
    updateButtons();
    status.textContent = 'Reading the SD card…';
    try {
      const info = await send('storage', { host: target, path, offset: append ? offset : 0 });
      if (signal.aborted || target !== host || !state || running) return;
      const modern = Array.isArray(info.files);
      folder = path;
      if (!append || offset === 0) { offset = 0; rows.replaceChildren(); }
      const files = modern ? info.files.map(({ name, ...file }) => {
        const basename = name.split('/').pop();
        return { ...file, name: basename, path: `${path === '/' ? '' : path}/${basename}` };
      }) : info.jobBytes === null ? [] : [{ name: 'Drawing commands', size: info.jobBytes }];
      for (const file of files) addFile(file, target);
      if (!rows.rows.length) empty('This folder is empty.');
      offset += files.length;
      parent.hidden = path === '/';
      more.hidden = !info.more;
      pathLabel.textContent = modern ? path : '';
      view.querySelector('#storage-capacity').hidden = !modern;
      view.querySelector('#storage-legacy').hidden = modern;
      view.querySelector('#storage-free-label').textContent = modern ? 'Free' : 'Reported available';
      view.querySelector('#storage-free').textContent = formatBytes(modern ? Number(info.freeBytes) : info.availableBytes);
      view.querySelector('#storage-total').textContent = modern ? formatBytes(Number(info.totalBytes)) : '';
      space.hidden = false;
      status.textContent = '';
    } catch (error) { if (!signal.aborted && target === host) status.textContent = error.message; }
    finally {
      reading = false;
      if (!signal.aborted) updateStorage();
    }
  }

  refresh.addEventListener('click', () => load(folder));
  parent.addEventListener('click', () => load(folder.slice(0, folder.lastIndexOf('/')) || '/'));
  more.addEventListener('click', () => load(folder, true));
  document.addEventListener('botstate', updateStorage, { signal });
  updateStorage();
}

export function printProject(project, drawing) {
  const target = host;
  const request = (action, data, progress) => send(action, { ...data, host: target }, progress);
  let phase = 0;
  let busy = false;
  let checkingHome = false;
  let calibration = 70;
  const box = opening(project.wall);
  let carriage = box.top + 350;
  let homeY;
  let startUnconfirmed = false;
  let previewUnavailable = false;
  const inks = drawing.passes?.map(pass => pass.name ?? CMYK_INKS.find(ink => ink.code === pass.code)?.name ?? pass.code);
  const colorApi = drawing.passes?.some(pass => pass.commandCode) ? MARKER_PALETTE_CONTROL_API : COLOR_CONTROL_API;
  const wizard = modalSignal();

  function page() {
    const estimatedHomeY = state?.home45Y ?? project.wall.span / 2 - box.top;
    const canUse45DegreePosition = state?.controlApi >= PRINT_REFERENCE_CONTROL_API &&
      estimatedHomeY >= 0 && box.top + estimatedHomeY <= box.bottom;
    const rateApi = project.travel?.maxMotorRate > TRAVEL_LIMITS.motorRate ? HIGH_TRAVEL_RATE_CONTROL_API : TRAVEL_RATE_CONTROL_API;
    const needsRateUpdate = project.travel?.enabled && project.travel.minMotorRate !== undefined && !(state?.controlApi >= rateApi);
    const needsMotorLimitUpdate = project.travel?.enabled && project.travel.useMotorLimit && !(state?.controlApi >= PRINT_REFERENCE_CONTROL_API);
    const sections = [
      `<p>Confirm the wall for this drawing. The saved pin spacing and drawing job will be sent to the bot.</p>
       <p id="print-wall" class="print-wall"></p><p id="print-space" class="muted"></p><p id="print-readiness" role="status"></p>
       <div id="upload-progress" class="upload-progress" hidden><progress aria-label="Drawing upload progress" max="100" value="0"></progress><output>0%</output></div>
       <div class="modal-actions"><button class="primary" data-action="prepare">Send drawing</button></div>`,
      `${canUse45DegreePosition ? `<p>If the bot is hanging at center with both belts at 45°, you can use that position as home.</p>
       <button type="button" data-action="home-45">Use 45° position</button>` : ''}
       <p>To home the belts, place their loops on the homing screws. Toggle Retract for either belt or both. Turn off each motor as soon as its belt is fully retracted, then continue.</p>
       ${beltRows('belt', 'Retract', 'Extend')}
       <div class="modal-actions"><button class="primary" data-action="belts-ready">Belts are retracted</button></div>`,
      `<p>Make sure both belts are clear. The bot will extend to its calculated home position.</p>
       <div class="modal-actions"><button class="primary" data-action="home">Extend to home</button></div>`,
      `<p>${homeY === undefined ? 'Hang the bot from the wall pins using the extended belt loops. ' : ''}${inks?.length ? 'Install <strong id="first-marker"></strong> with its tip clear of the wall. ' : ''}Test the angle and adjust until the pen just touches the wall. You can raise or lower the carriage to check contact.</p>
       <div class="jog"><span>Carriage</span><button data-position="raise">Raise</button><button data-position="lower">Lower</button></div><p id="carriage-limit" class="muted" hidden>The next step down would pass the saved marker limit.</p>
       <div class="field"><label for="angle">Pen angle</label><output for="angle" id="angle-value"></output><input id="angle" type="range" min="0" max="180" step="1"></div>
       <div class="modal-actions"><button data-action="pen">Test angle</button><button class="primary" data-action="pen-ready">Confirm pen angle</button></div>`,
      `<p>The bot is ready. It will show progress on its own display once you start the drawing.</p>${needsRateUpdate ? '<p>Update the firmware to set minimum and maximum pen-up speeds.</p>' : needsMotorLimitUpdate ? '<p>Update the firmware to use the motor speed limit for pen-up travel.</p>' : project.travel?.enabled && !(state?.controlApi >= TRAVEL_CONTROL_API) ? '<p>This firmware uses drawing speed for pen-up travel.</p>' : ''}
       <div class="modal-actions"><button class="primary" data-action="start">Start drawing</button></div>`,
      `<p>${previewUnavailable ? 'Studio could not save the live preview. ' : ''}The bot is drawing. You can follow progress on its display.</p><div class="modal-actions"><button class="primary" data-close>Done</button></div>`,
    ];
    const titles = ['Send drawing', canUse45DegreePosition ? 'Set the starting position' : 'Retract the belts', 'Extend to home', 'Calibrate the pen', 'Ready to draw', 'Drawing started'];
    const view = modal(`<div class="modal-head"><h2 id="modal-title">${titles[phase]}</h2><button data-close type="button" aria-label="Close">×</button></div>
      ${phase < 5 ? `<p class="step-label">Step ${phase + 1} of 5</p>` : ''}${sections[phase]}<p id="print-status" role="status" aria-live="polite"></p>`);
    view.querySelector('#print-wall')?.append(`${project.name} · ${project.wall.name} · ${project.wall.span} mm between pins`);
    view.querySelector('#first-marker')?.append(inks[0]);
    if (phase === 0) {
      const bytes = new Blob([drawing.commands]).size;
      view.querySelector('#print-space').textContent = `${formatBytes(bytes)} drawing${inks?.length ? ` · ${inks.join(' → ')}` : ''}`;
      refreshSendDrawing(view);
      document.addEventListener('botstate', () => {
        if (phase === 0) refreshSendDrawing(view);
      }, { signal: modalSignal() });
    }
    const angle = view.querySelector('#angle');
    if (angle) {
      const output = view.querySelector('#angle-value');
      angle.value = calibration;
      output.value = `${calibration}°`;
      angle.addEventListener('input', () => { calibration = Number(angle.value); output.value = `${calibration}°`; });
      limitCarriage(view);
    }
    const start = view.querySelector('[data-action="start"]');
    if (start) start.disabled = startUnconfirmed || needsMotorLimitUpdate || needsRateUpdate;
    if (phase === 1) {
      const next = view.querySelector('[data-action="belts-ready"]');
      const use45 = view.querySelector('[data-action="home-45"]');
      const enable = beltControls(view, () => target, view.querySelector('#print-status'), modalSignal(), moving => {
        next.disabled = moving || busy;
        if (use45) use45.disabled = next.disabled;
      });
      document.addEventListener('botstate', () => { if (next.isConnected) enable(Boolean(state && state.phase === 'RetractBelts')); }, { signal: modalSignal() });
    }
    for (const button of view.querySelectorAll('[data-action], [data-position]')) button.addEventListener('click', () => run(view, button));
  }

  function refreshSendDrawing(view) {
    const sendButton = view.querySelector('[data-action="prepare"]');
    if (!sendButton) return;
    let message = '';
    if (!state || running || host !== target) message = 'Waiting for the bot to connect.';
    else if (state.moving) message = 'Waiting for the bot to stop moving.';
    else if (inks?.length && !(state.controlApi >= colorApi)) message = 'Update the bot firmware to send this color print.';
    else if (!(state.controlApi >= 2) && state.phase !== 'SetTopDistance' && state.phase !== 'BeginDrawing' &&
        !(state.phase === 'SvgSelect' && state.topDistance === project.wall.span)) {
      message = 'Restart the bot to exit its previous setup. Leave this window open and send the new drawing when it reconnects.';
    }
    sendButton.disabled = busy || Boolean(message);
    const status = view.querySelector('#print-readiness');
    if (status.textContent !== message) status.textContent = message;
  }

  function limitCarriage(view) {
    const lower = view.querySelector('[data-position="lower"]');
    if (!lower) return;
    view.querySelector('[data-position="raise"]').disabled = carriage - 100 < box.top;
    lower.disabled = carriage + 100 > box.bottom;
    view.querySelector('#carriage-limit').hidden = !lower.disabled;
  }

  async function waitFor(next, seconds) {
    const deadline = Date.now() + (Math.max(12, Number(seconds) + 10) || 30) * 1000;
    while (Date.now() < deadline) {
      const current = await request('state');
      if (next(current)) return;
      await new Promise(resolve => setTimeout(resolve, 650));
    }
    throw new Error('The bot is still moving. Check its display before continuing.');
  }

  function homingDelay(milliseconds) {
    if (wizard.aborted || !milliseconds) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        wizard.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, milliseconds);
      wizard.addEventListener('abort', finish, { once: true });
    });
  }

  async function completeHoming(status) {
    const current = await request('state');
    if (wizard.aborted) return false;
    if (current.phase === 'PenCalibration' && !current.moving) return true;
    if (current.phase !== 'ExtendToHome' && current.phase !== 'PenCalibration') {
      throw new Error('The bot is outside the homing step. Reopen Print to start setup again.');
    }

    let startFailure;
    if (current.phase === 'ExtendToHome' && !current.moving) {
      let estimate = 0;
      try {
        estimate = Number(await request('home'));
      } catch (error) {
        startFailure = error;
      }
      if (Number.isFinite(estimate) && estimate > 0) await homingDelay(estimate * 1000);
    }

    let stationaryChecks = 0;
    while (!wizard.aborted) {
      let latest;
      try {
        latest = await request('state');
      } catch {
        stationaryChecks = 0;
        status.textContent = 'Waiting for the bot to reconnect…';
        await homingDelay(2000);
        continue;
      }
      if (wizard.aborted) return false;
      if (latest.phase === 'PenCalibration' && !latest.moving) return true;
      if (latest.phase !== 'ExtendToHome' && latest.phase !== 'PenCalibration') {
        throw new Error('The bot left the homing step. Reopen Print to start setup again.');
      }
      if (latest.moving) {
        startFailure = undefined;
        stationaryChecks = 0;
        status.textContent = 'Waiting for the bot to finish homing…';
      } else {
        status.textContent = 'The belts have stopped. Checking for pen calibration…';
        if (++stationaryChecks >= 3) {
          throw new Error(startFailure?.message ?? 'The bot is stationary and has not confirmed home. Check the bot before trying again.');
        }
      }
      await homingDelay(2000);
    }
    return false;
  }

  async function run(view, button) {
    if (busy || (button.dataset.action === 'start' && startUnconfirmed)) return;
    busy = true;
    const action = button.dataset.action;
    checkingHome = action === 'home';
    const status = view.querySelector('#print-status');
    const controls = view.querySelectorAll('button, input');
    controls.forEach(control => { control.disabled = !(checkingHome && control.hasAttribute('data-close')); });
    try {
      if (action === 'prepare') {
        const indicator = view.querySelector('#upload-progress');
        const bar = indicator.querySelector('progress');
        const percent = indicator.querySelector('output');
        indicator.hidden = false;
        bar.value = 0;
        percent.value = '0%';
        status.textContent = 'Sending wall geometry…';
        state = await request(action, { span: project.wall.span, drop: project.wall.drop, commands: drawing.commands }, progress => {
          bar.value = progress.total ? Math.floor(progress.sent / progress.total * 100) : 0;
          percent.value = `${bar.value}%`;
          status.textContent = progress.stage === 'geometry' ? 'Sending wall geometry…' :
            `${formatBytes(progress.sent)} of ${formatBytes(progress.total)} received by the bot`;
        });
        phase = 1;
      } else if (action === 'belts-ready') {
        state = await request(action);
        phase = 2;
      } else if (action === 'home-45') {
        state = await request(action, { drop: project.wall.drop });
        homeY = state.homeY;
        carriage = box.top + homeY;
        const marker = await request('manual-state').catch(() => null);
        if (Number.isInteger(marker?.downAngle) && marker.downAngle >= 0) calibration = marker.downAngle;
        phase = 3;
      } else if (action === 'home') {
        status.textContent = 'Extending to home…';
        if (!await completeHoming(status)) return;
        phase = 3;
      } else if (button.dataset.position) {
        const seconds = await request('pen-position', { command: button.dataset.position });
        if (Number(seconds) > 0) carriage += button.dataset.position === 'lower' ? 100 : -100;
        await waitFor(value => !value.moving, seconds);
        return;
      } else if (action === 'pen') {
        await request(action, { angle: calibration });
        return;
      } else if (action === 'pen-ready') {
        await request(action, { angle: calibration });
        phase = 4;
      } else if (action === 'start') {
        let job;
        if (state?.controlApi >= 6) {
          job = crypto.randomUUID();
          try {
            await savePrint({ job, host: target, name: project.name, wall: project.wall, strokes: drawing.strokes, passes: drawing.passes, homeY });
          } catch {
            previewUnavailable = true;
          }
        }
        startUnconfirmed = true;
        const travel = state?.controlApi >= TRAVEL_CONTROL_API ? project.travel : undefined;
        await request(action, { speed: project.speed, travel, job });
        running = true;
        if (job && target === host) {
          liveTab.dataset.host = target;
          liveTab.hidden = false;
        }
        showConnection();
        if (job && !wizard.aborted && dialog.open) {
          closeModal();
          location.hash = 'live';
          return;
        }
        state = null;
        phase = 5;
      }
    } catch (error) {
      status.textContent = action === 'start'
        ? 'The start could not be confirmed. Check the bot’s display before trying another job.'
        : error.message;
      return;
    } finally {
      busy = false;
      checkingHome = false;
      controls.forEach(control => { control.disabled = false; });
      if (!wizard.aborted) {
        if (phase === 0) refreshSendDrawing(view);
        limitCarriage(view);
      }
      if (action === 'start' && startUnconfirmed) button.disabled = true;
    }
    if (!wizard.aborted && dialog.open) page();
  }

  dialog.addEventListener('cancel', event => { if (busy && !checkingHome) event.preventDefault(); }, { signal: wizard });
  page();
}

function modalSignal() {
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  return controller.signal;
}
