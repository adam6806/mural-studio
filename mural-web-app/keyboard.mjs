import { opening } from './drawing.mjs';

const directions = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

export function keyboardControls(container, { send, getWalls, getHost, signal, report, onPenChange }) {
  const section = container.querySelector('#keyboard-driving');
  const wallSelect = section.querySelector('select');
  const pad = section.querySelector('[data-keyboard-pad]');
  const position = section.querySelector('[data-position-label]');
  const returnButton = section.querySelector('[data-return-position]');
  const homeButtons = [...section.querySelectorAll('[data-origin]')];
  let walls = [];
  let enabled = false;
  let returnSupported = false;
  let returnAvailable = false;
  let referencing = false;
  let reference;
  let held;
  let reading = false;

  function refresh() {
    section.hidden = !enabled;
    wallSelect.disabled = referencing || Boolean(held) || !walls.length;
    homeButtons.forEach(button => { button.disabled = referencing || Boolean(held) || !walls.length; });
    returnButton.hidden = !returnSupported;
    returnButton.disabled = !held?.returning && (referencing || !returnAvailable || Boolean(held));
    returnButton.textContent = held?.returning ? 'Stop return' : 'Return to 45°';
    pad.tabIndex = reference ? 0 : -1;
    pad.setAttribute('aria-disabled', String(!reference));
    pad.classList.toggle('armed', Boolean(reference));
  }

  async function readPosition() {
    if (reading || !enabled || !reference) return;
    reading = true;
    const wall = reference;
    try {
      const state = await send('manual-state');
      showPosition(state, wall);
    } catch (error) {
      if (!signal.aborted) report(error.message);
    } finally { reading = false; }
  }

  function showPosition(state, wall) {
    if (signal.aborted || !wall || reference !== wall) return;
    returnAvailable = state.returnAvailable === true;
    if (!state.referenced || state.span !== wall.span) {
      stop();
      reference = null;
      position.textContent = 'Set a starting position after moving either belt independently.';
      refresh();
      return;
    }
    const box = opening(wall);
    const x = Math.round(state.x - box.width / 2);
    const height = Math.round(box.bottom - box.top - state.y);
    const location = x === 0 ? 'At the pin midpoint' : `${Math.abs(x)} mm ${x < 0 ? 'left' : 'right'} of midpoint`;
    position.textContent = `${location} · ${height} mm above marker limit`;
    refresh();
  }

  function stop(message) {
    if (!held) return;
    const move = held;
    held = null;
    clearInterval(move.timer);
    send('jog-stop', { host: move.host, token: move.token }).then(() => {
      if (message && !held && !signal.aborted) report(message);
      return readPosition();
    }).catch(error => {
      if (!signal.aborted) report(error.message);
    });
    refresh();
  }

  async function start(key) {
    if (!enabled || !reference || held) return;
    const returning = key === 'return';
    if (returning && (!returnSupported || !returnAvailable)) return;
    const move = { host: getHost(), token: crypto.randomUUID(), key, returning, acknowledged: false };
    held = move;
    const options = { host: move.host, token: move.token };
    move.timer = setInterval(() => {
      if (held !== move) return;
      const started = move.acknowledged;
      send('jog-hold', options).then(state => {
        if (held !== move) return;
        if ('referenced' in state) showPosition(state, reference);
        else readPosition();
        if (returning && held === move && state.jogEnd === 'returned') stop('Back at the 45° position.');
      }).catch(error => {
        if (started && held === move) { stop(); report(error.message); }
      });
    }, 400);
    refresh();
    if (returning) report('Returning to the 45° position…');
    try {
      await send('jog-start', { ...options, direction: returning ? 'return' : directions[key] });
      if (returning && !signal.aborted && getHost() === move.host) onPenChange();
      if (held !== move) { await send('jog-stop', options); return; }
      move.acknowledged = true;
    } catch (error) {
      if (held === move) { stop(); report(error.message); }
    }
  }

  for (const button of homeButtons) {
    button.addEventListener('click', async () => {
      const wall = walls.find(item => item.id === wallSelect.value);
      if (!wall || !enabled) return;
      const host = getHost();
      referencing = true;
      refresh();
      try {
        await send('manual-home', { host, span: wall.span, drop: wall.drop, origin: button.dataset.origin });
        if (signal.aborted || getHost() !== host || !enabled) return;
        reference = wall;
        refresh();
        await readPosition();
        if (!signal.aborted) pad.focus();
      } catch (error) { report(error.message); }
      finally { referencing = false; refresh(); }
    });
  }

  wallSelect.addEventListener('change', () => {
    stop();
    reference = null;
    returnAvailable = false;
    position.textContent = '';
    refresh();
  });
  returnButton.addEventListener('click', () => {
    if (held?.returning) stop('Return stopped.');
    else start('return');
  });
  pad.addEventListener('keydown', event => {
    if (!directions[event.key] && event.key !== ' ') return;
    event.preventDefault();
    if (event.repeat || !reference) return;
    if (event.key === ' ') {
      send('pen-toggle').then(() => { onPenChange(); report('Marker toggled.'); }).catch(error => report(error.message));
    } else start(event.key);
  });
  window.addEventListener('keyup', event => { if (held?.key === event.key) stop(); }, { signal });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && held?.returning) {
      event.preventDefault();
      stop('Return stopped.');
    }
  }, { signal });
  window.addEventListener('blur', () => stop(held?.returning ? 'Return stopped.' : undefined), { signal });
  window.addEventListener('pagehide', () => stop(), { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); }, { signal });
  pad.addEventListener('blur', () => { if (!held?.returning) stop(); });
  signal.addEventListener('abort', () => stop());

  getWalls().then(result => {
    if (signal.aborted) return;
    walls = result.sort((a, b) => a.name.localeCompare(b.name));
    wallSelect.replaceChildren();
    if (!walls.length) wallSelect.append(new Option('Create a wall setup first', ''));
    else for (const wall of walls) wallSelect.append(new Option(wall.name, wall.id));
    refresh();
  }).catch(error => report(error.message));

  return (canDrive, canReturn = false) => {
    if (enabled && !canDrive) { stop(); reference = null; returnAvailable = false; position.textContent = ''; }
    enabled = canDrive;
    returnSupported = canReturn;
    refresh();
    if (reference && !held) readPosition();
  };
}
