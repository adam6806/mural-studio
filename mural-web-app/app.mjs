import * as records from './storage.mjs';
import { opening, frame, rotationFor, pathPreview, moveArtwork, estimateRunSeconds, drawingHome, travelMoves, printTimeline, zoomView, drawingView, artworkView, DEFAULT_TRAVEL, TRAVEL_LIMITS, CMYK_INKS, MARKER_PASS_CODES } from './drawing.mjs';
import { readArtworkFile, artworkUrl, generate, generationSettings, generationOptions, compareMarkerPalettes } from './artwork.mjs';
import { modal, closeModal, canOpenPrint, canPrintMarkerPalette, botPulleyDiameter, initializeBot, printProject, showBotControls, showStorage, botHost, printProgress, stopPrint, printMarker } from './printer.mjs';

const main = document.querySelector('#main');
const byId = id => document.getElementById(id);
const svgNs = 'http://www.w3.org/2000/svg';
const units = value => `${Math.round(value).toLocaleString()} mm`;
const $ = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const svg = (tag, attributes = {}) => {
  const element = document.createElementNS(svgNs, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
};
const button = (label, action, className) => {
  const element = $('button', label, className);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
};

let project;
let markerCatalog = [];
let selected;
let mode = 'layout';
let revision = 0;
let rendered;
let generating;
let previewWork = Promise.resolve();
let sliderEdit;
let sliderDrawing;
let route = 0;
let pageLifetime;
let viewport;
let fitPreviewWhenReady = false;
let aligningBackground = false;
let drag;
let draggedLayer;
let noticeTimer;
let pendingSave = Promise.resolve();
const images = new Map();

function notice(message) {
  const element = byId('notice');
  element.textContent = message;
  element.classList.add('visible');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => element.classList.remove('visible'), 5200);
}

function heading(title, description, actionLabel, action) {
  const section = $('section', null, 'overview');
  const row = $('div', null, 'heading-row');
  const copy = $('div');
  copy.append($('h1', title), $('p', description, 'muted'));
  row.append(copy, button(actionLabel, action, 'primary'));
  section.append(row);
  main.replaceChildren(section);
  return section;
}

function empty(section, title, detail) {
  const element = $('div', null, 'empty-state');
  element.append($('h2', title), $('p', detail, 'muted'));
  section.append(element);
}

function wallGraphic(wall) {
  const box = opening(wall);
  const pad = wall.span * 0.13;
  const graph = svg('svg', { viewBox: `${-wall.span / 2 - pad} ${-pad} ${wall.span + pad * 2} ${wall.drop + pad * 2}`, 'aria-hidden': 'true' });
  graph.append(svg('rect', { x: box.left, y: box.top, width: box.width, height: box.bottom - box.top, class: 'thumbnail-paper' }));
  graph.append(svg('line', { x1: -wall.span / 2, y1: 0, x2: wall.span / 2, y2: 0, class: 'thumb-pin-line' }));
  for (const x of [-wall.span / 2, wall.span / 2]) graph.append(svg('circle', { cx: x, cy: 0, r: wall.span / 82, class: 'thumb-pin' }));
  return graph;
}

function projectGraphic(item) {
  const box = opening(item.wall);
  const printable = { x: box.left, y: box.top, width: box.width, height: box.bottom - box.top };
  const graph = svg('svg', {
    viewBox: `${printable.x} ${printable.y} ${printable.width} ${printable.height}`,
    preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true',
  });
  appendRect(graph, printable, 'thumbnail-paper');

  if (item.thumbnail) {
    graph.append(svg('path', { d: item.thumbnail, class: 'thumb-ink', 'vector-effect': 'non-scaling-stroke' }));
  } else if (item.items.length) {
    const clipId = `project-opening-${item.id}`;
    const defs = svg('defs');
    const clip = svg('clipPath', { id: clipId });
    appendRect(clip, printable, '');
    defs.append(clip);
    const artworkLayer = svg('g', { 'clip-path': `url(#${clipId})` });
    for (const artwork of item.items) {
      artworkLayer.append(svg('image', { ...imagePlacement(artwork, item.wall), href: imageFor(artwork) }));
    }
    graph.append(defs, artworkLayer);
  }
  return graph;
}

function removableCard(content, store, item, kind) {
  const card = $('article', '', 'card');
  const actions = $('div', '', 'card-actions');
  const remove = button('Delete', () => confirmDelete(store, item, kind), 'quiet');
  remove.setAttribute('aria-label', `Delete ${kind} ${item.name}`);
  actions.append(remove);
  card.append(content, actions);
  return card;
}

function confirmDelete(store, item, kind) {
  const token = route;
  const view = modal(`<div class="modal-head"><h2 id="modal-title">Delete ${kind}?</h2></div>
    <p data-delete-message></p><p role="status"></p>
    <div class="modal-actions"><button type="button" data-close autofocus>Cancel</button><button type="button" class="danger" data-delete>Delete ${kind}</button></div>`);
  const description = store === 'walls' ? `Delete “${item.name}” from Wall setups? Existing projects keep their saved measurements.` :
    store === 'markers' ? `Delete “${item.name}” from Colors? Existing projects keep their saved swatches.` :
    `Delete the saved project “${item.name}” and its artwork?`;
  view.querySelector('[data-delete-message]').textContent = description;
  const remove = view.querySelector('[data-delete]');
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    try {
      if (store === 'markers') await records.removeMarker(item.id);
      else await records.remove(store, item.id);
      if (!remove.isConnected || token !== route) return;
      closeModal();
      await navigate();
    } catch (error) {
      if (!remove.isConnected) return;
      view.querySelector('[role="status"]').textContent = error.message;
      remove.disabled = false;
    }
  });
}

async function showProjects(token) {
  const projects = await records.list('projects');
  if (token !== route) return;
  const section = heading('Projects', 'Lay out your artwork offline. Send it when the bot is ready.', 'New project', openNewProject);
  if (!projects.length) return empty(section, 'No projects yet', 'Create a project using a saved wall setup.');
  const grid = $('div', null, 'cards');
  for (const item of projects.sort((a, b) => b.updated - a.updated)) {
    const card = $('a', null, 'card-content');
    card.href = `#project/${item.id}`;
    const visual = $('div', null, 'card-visual project-visual');
    visual.append(projectGraphic(item));
    const info = $('div', null, 'card-info');
    info.append($('h2', item.name), $('p', `${item.wall.name} · ${item.finalized ? 'Ready to print' : 'Draft'}`, 'muted'));
    card.append(visual, info);
    grid.append(removableCard(card, 'projects', item, 'project'));
  }
  section.append(grid);
}

async function showWalls(token) {
  const walls = await records.list('walls');
  if (token !== route) return;
  const section = heading('Wall setups', 'Save the pin spacing and marker limit for each wall.', 'New wall setup', () => wallForm());
  if (!walls.length) return empty(section, 'No wall setups yet', 'Measure the distance between the pins and from the pin line to the bottom marker limit.');
  const grid = $('div', null, 'cards');
  for (const wall of walls.sort((a, b) => a.name.localeCompare(b.name))) {
    const card = button('', () => wallForm(wall), 'card-content');
    const visual = $('div', null, 'card-visual');
    visual.append(wallGraphic(wall));
    const info = $('div', null, 'card-info');
    info.append($('h2', wall.name), $('p', `${units(wall.span)} between pins · ${units(wall.drop)} to limit`, 'muted'));
    card.append(visual, info);
    grid.append(removableCard(card, 'walls', wall, 'wall setup'));
  }
  section.append(grid);
}

function markerSwatch(color, className) {
  const swatch = svg('svg', { class: className, viewBox: '0 0 20 20', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  swatch.append(svg('rect', { width: 20, height: 20, fill: color }));
  return swatch;
}

async function showColors(token) {
  const markers = await records.listMarkers();
  if (token !== route) return;
  const section = heading('Colors', 'Manage your markers and their swatches. The starting colors are estimates from your marker photo.', 'Add marker', () => markerForm());
  if (!markers.length) return empty(section, 'No markers yet', 'Add a marker and choose a swatch for its ink.');
  const grid = $('div', null, 'cards');
  for (const marker of markers.sort((a, b) => a.name.localeCompare(b.name))) {
    const edit = button('', () => markerForm(marker), 'card-content');
    edit.setAttribute('aria-label', `Edit marker ${marker.name}`);
    const visual = $('div', null, 'card-visual');
    visual.append(markerSwatch(marker.color, 'marker-color'));
    const info = $('div', null, 'card-info');
    info.append($('h2', marker.name), $('p', marker.color.toUpperCase(), 'muted'));
    edit.append(visual, info);
    const card = removableCard(edit, 'markers', marker, 'marker');
    card.classList.add('marker-card');
    grid.append(card);
  }
  section.append(grid);
}

function markerForm(marker) {
  const token = route;
  const view = modal(`<form><div class="modal-head"><h2 id="modal-title">${marker ? 'Edit marker' : 'Add marker'}</h2><button data-close type="button" aria-label="Close">×</button></div>
    <label class="field">Marker name<input name="name" required maxlength="80"></label>
    <label class="field">Ink swatch<input name="color" type="color"></label>
    <p role="status"></p><div class="modal-actions"><button class="primary" type="submit">Save marker</button></div></form>`);
  const form = view.querySelector('form');
  form.elements.name.value = marker?.name ?? '';
  form.elements.color.value = marker?.color ?? '#242424';
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    const status = form.querySelector('[role="status"]');
    if (!name) { status.textContent = 'Enter a marker name.'; return; }
    const save = form.querySelector('[type="submit"]');
    save.disabled = true;
    try {
      await records.saveMarker({ id: marker?.id ?? crypto.randomUUID(), name, color: form.elements.color.value });
      if (!form.isConnected || token !== route) return;
      closeModal();
      await navigate();
    } catch (error) {
      status.textContent = error.message;
      save.disabled = false;
    }
  });
}

function wallForm(wall, after) {
  const view = modal(`<form><div class="modal-head"><h2 id="modal-title">${wall ? 'Edit wall setup' : 'New wall setup'}</h2><button data-close type="button" aria-label="Close">×</button></div>
    <label class="field">Wall name<input name="name" placeholder="Office wall" required maxlength="80"></label>
    <label class="field">Distance between pins (mm)<input name="span" type="number" min="1" max="100000" step="1" required></label>
    <label class="field">Pin line to bottom marker limit (mm)<input name="drop" type="number" min="1" max="100000" step="0.1" required></label>
    <p class="muted">Projects keep their saved measurements until you apply an updated wall setup.</p>
    <div class="modal-actions"><button class="primary" type="submit">Save wall setup</button></div></form>`);
  const form = view.querySelector('form');
  for (const field of ['name', 'span', 'drop']) form.elements[field].value = wall?.[field] ?? '';
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const entry = { id: wall?.id ?? crypto.randomUUID(), name: form.elements.name.value.trim(),
      span: Number(form.elements.span.value), drop: Number(form.elements.drop.value) };
    if (!entry.name || entry.drop <= opening(entry).top) return notice('Enter a name and a marker limit below the reserved top area.');
    try {
      if (wall) await records.update('walls', entry);
      else await records.save('walls', entry);
      closeModal();
      if (after) await after();
      else if (location.hash === '#walls') await navigate();
      notice('Wall setup saved.');
    } catch (error) { notice(error.message); }
  });
}

async function openNewProject() {
  const walls = await records.list('walls');
  if (!walls.length) return wallForm(null, openNewProject);
  const view = modal(`<form><div class="modal-head"><h2 id="modal-title">New project</h2><button data-close type="button" aria-label="Close">×</button></div>
     <label class="field">Project name<input name="name" required maxlength="80"></label><label class="field">Wall setup<select name="wall"></select></label>
     <div class="modal-actions"><button id="new-wall-inline" type="button">New wall setup</button><button class="primary" type="submit">Create project</button></div></form>`);
  const form = view.querySelector('form');
  fillWalls(form.elements.wall, walls);
  view.querySelector('#new-wall-inline').addEventListener('click', () => wallForm(null, openNewProject));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) return notice('Enter a project name.');
    const wall = walls.find(entry => entry.id === form.elements.wall.value);
    const item = { id: crypto.randomUUID(), name, wall, items: [], updated: Date.now(),
      mode: 'path', spacing: 4, speed: 650, finalized: false };
    try {
      await records.save('projects', item);
      closeModal();
      location.hash = `project/${item.id}`;
    } catch (error) { notice(error.message); }
  });
}

function fillWalls(select, walls) {
  for (const wall of walls.sort((a, b) => a.name.localeCompare(b.name))) {
    const option = $('option', `${wall.name} · ${units(wall.span)} × ${units(wall.drop)}`);
    option.value = wall.id;
    select.append(option);
  }
}

async function changeWall() {
  const walls = await records.list('walls');
  const view = modal(`<form><div class="modal-head"><h2 id="modal-title">Apply wall setup</h2><button data-close type="button" aria-label="Close">×</button></div>
     <label class="field">Wall setup<select name="wall" required></select></label>
     <p class="muted">Artwork keeps its size and position relative to the pin midpoint and bottom marker limit.</p>
     <div class="modal-actions"><button id="new-wall-inline" type="button">New wall setup</button><button class="primary" type="submit">Apply measurements</button></div></form>`);
  const form = view.querySelector('form');
  fillWalls(form.elements.wall, walls);
  if (walls.some(wall => wall.id === project.wall.id)) form.elements.wall.value = project.wall.id;
  view.querySelector('#new-wall-inline').addEventListener('click', () => wallForm(null, changeWall));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const wall = walls.find(entry => entry.id === form.elements.wall.value);
    if (!wall) return;
    project.wall = wall;
    viewport = null;
    changed();
    closeModal();
    refreshEditor();
  });
}

function persist() {
  project.updated = Date.now();
  const snapshot = structuredClone(project);
  byId('save-state').textContent = 'Saving…';
  pendingSave = pendingSave.catch(() => {}).then(() => records.update('projects', snapshot));
  pendingSave.then(() => {
    if (project?.id === snapshot.id && project.updated === snapshot.updated) byId('save-state').textContent = 'Saved';
  }).catch(error => notice(`Could not save this project. ${error.message}`));
  return pendingSave;
}

function changed({ geometry = true, keepPreview = false } = {}) {
  revision++;
  project.finalized = false;
  project.thumbnail = '';
  sliderEdit = null;
  sliderDrawing = keepPreview && mode === 'preview' ? (sliderDrawing ?? rendered) : null;
  if (geometry) rendered = null;
  persist();
  refreshActions();
  if (mode === 'preview' && !rendered) preview().catch(() => {});
}

function reorderLayer(id, anchor, above) {
  if (!moveArtwork(project.items, id, anchor, above)) return;
  changed();
  artRows();
  board();
}

function artRows() {
  const list = byId('artwork-list');
  list.replaceChildren();
  if (!project.items.length) {
    list.append($('li', 'Add artwork to the wall.', 'muted artwork-empty'));
    return;
  }
  const frontToBack = [...project.items].reverse();
  for (const [index, artwork] of frontToBack.entries()) {
    const row = $('li', null, 'artwork-row');
    row.id = `layer-${artwork.id}`;
    row.classList.toggle('selected', selected === artwork.id);
    const select = button(artwork.name, () => {
      aligningBackground = false;
      selected = artwork.id;
      setMode('layout');
      artRows();
      board();
    }, 'artwork-select');
    select.title = artwork.name;
    select.setAttribute('aria-pressed', String(selected === artwork.id));
    select.draggable = true;
    select.addEventListener('dragstart', event => {
      draggedLayer = artwork.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-mural-layer', artwork.id);
    });
    select.addEventListener('dragend', () => {
      draggedLayer = null;
      list.querySelectorAll('[data-drop]').forEach(element => delete element.dataset.drop);
    });
    const dropAbove = event => {
      const bounds = row.getBoundingClientRect();
      return event.clientY < bounds.top + bounds.height / 2;
    };
    row.addEventListener('dragover', event => {
      if (!draggedLayer || draggedLayer === artwork.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      row.dataset.drop = dropAbove(event) ? 'above' : 'below';
    });
    row.addEventListener('dragleave', event => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    });
    row.addEventListener('drop', event => {
      if (!draggedLayer || !event.dataTransfer.types.includes('application/x-mural-layer')) return;
      event.preventDefault();
      const source = draggedLayer;
      draggedLayer = null;
      delete row.dataset.drop;
      reorderLayer(source, artwork.id, dropAbove(event));
    });
    const actions = $('div', null, 'layer-actions');
    for (const [label, step, direction] of [['↑', -1, 'up'], ['↓', 1, 'down']]) {
      const neighbor = frontToBack[index + step];
      const control = button(label, () => {
        reorderLayer(artwork.id, neighbor.id, step < 0);
        const moved = byId(row.id);
        (moved.querySelector(`[data-layer-step="${step}"]:enabled`) ?? moved.querySelector('.artwork-select')).focus();
      }, 'quiet');
      control.title = `Move ${artwork.name} ${direction}`;
      control.setAttribute('aria-label', control.title);
      control.dataset.layerStep = step;
      control.disabled = !neighbor;
      actions.append(control);
    }
    const erase = button('×', () => {
      project.items = project.items.filter(item => item.id !== artwork.id);
      if (selected === artwork.id) selected = project.items.at(-1)?.id;
      forgetImage(artwork.id);
      changed();
      refreshEditor();
    }, 'quiet');
    erase.setAttribute('aria-label', `Remove ${artwork.name}`);
    erase.title = `Remove ${artwork.name}`;
    actions.append(erase);
    row.append(select, actions);
    list.append(row);
  }
}

function imageFor(artwork) {
  if (!images.has(artwork.id)) images.set(artwork.id, artworkUrl(artwork));
  return images.get(artwork.id);
}

function forgetImage(id) {
  if (images.has(id)) URL.revokeObjectURL(images.get(id));
  images.delete(id);
}

async function importFiles(files) {
  const target = project;
  const token = route;
  if (!target) return;
  const imported = [];
  for (const file of files) {
    try {
      imported.push({ ...(await readArtworkFile(file)), name: file.name });
    } catch (error) { notice(`${file.name} · ${error.message}`); }
  }
  if (project !== target || route !== token || !imported.length) return;
  const box = opening(target.wall);
  const ready = imported.map((image, index) => {
    const width = Math.min(box.width * 0.68, (box.bottom - box.top) * 0.68 * image.ratio);
    const offset = (target.items.length + index) % 4 * box.width * 0.023;
    return { ...image, id: crypto.randomUUID(), width, x: -width / 2 + offset,
      bottom: (box.bottom - box.top - width / image.ratio) / 2 - offset };
  });
  project.items.push(...ready);
  if (project.mode === 'path' && ready.some(artwork => artwork.image)) project.mode = 'zigzag';
  aligningBackground = false;
  selected = ready.at(-1).id;
  setMode('layout');
  changed();
  refreshEditor();
}

function refreshBackgroundControls() {
  const photo = project.background;
  byId('background-section').hidden = mode !== 'layout';
  byId('add-background').textContent = photo ? 'Replace photo' : 'Add photo';
  byId('background-controls').hidden = !photo;
  if (!photo) return;
  byId('show-background').checked = photo.visible;
  const opacity = byId('background-opacity');
  opacity.value = photo.opacity;
  opacity.disabled = !photo.visible;
  opacity.setAttribute('aria-valuetext', `${photo.opacity}%`);
  byId('background-opacity-value').value = `${photo.opacity}%`;
  const align = byId('align-background');
  align.disabled = !photo.visible;
  align.textContent = aligningBackground ? 'Done aligning' : 'Align photo';
  byId('background-alignment-hint').hidden = !aligningBackground;
}

async function importBackground(file) {
  const target = project;
  const token = route;
  try {
    const photo = await readArtworkFile(file);
    if (project !== target || token !== route) return;
    if (!photo.image) throw new Error('Choose a JPEG or PNG photo.');
    const { span, drop } = project.wall;
    const width = Math.min(span, drop * photo.ratio);
    if (project.background) forgetImage(project.background.id);
    project.background = { ...photo, id: crypto.randomUUID(), width, x: -width / 2,
      bottom: (drop - width / photo.ratio) / 2, opacity: 45, visible: true };
    aligningBackground = true;
    viewport = null;
    setMode('layout');
    persist();
  } catch (error) {
    if (project === target && token === route) notice(error.message);
  }
}

function bindBackgroundControls() {
  const file = byId('background-file');
  const add = byId('add-background');
  add.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const photo = file.files[0];
    file.value = '';
    if (!photo) return;
    add.disabled = true;
    try { await importBackground(photo); }
    finally { add.disabled = false; }
  });
  byId('show-background').addEventListener('change', event => {
    project.background.visible = event.target.checked;
    if (!project.background.visible) aligningBackground = false;
    refreshBackgroundControls();
    board();
    persist();
  });
  const opacity = byId('background-opacity');
  opacity.addEventListener('input', () => {
    project.background.opacity = opacity.valueAsNumber;
    refreshBackgroundControls();
    board();
  });
  opacity.addEventListener('change', persist);
  byId('align-background').addEventListener('click', () => {
    aligningBackground = !aligningBackground;
    refreshBackgroundControls();
    board();
  });
  byId('remove-background').addEventListener('click', () => {
    forgetImage(project.background.id);
    delete project.background;
    aligningBackground = false;
    refreshBackgroundControls();
    board();
    persist();
    add.focus();
  });
}

function appendRect(parent, geometry, className) {
  parent.append(svg('rect', { ...geometry, class: className }));
}

function imagePlacement(item, wall) {
  const geometry = frame(item, wall);
  const { angle, cx, cy } = rotationFor(item, geometry);
  return angle ? { ...geometry, transform: `rotate(${angle} ${cx} ${cy})` } : geometry;
}

function imageHandles(item, wall, pixel) {
  const { x, y, width, height, transform } = imagePlacement(item, wall);
  const handles = svg('g', transform ? { transform } : {});
  appendRect(handles, { x, y, width, height }, 'selection');
  const size = Math.max(5, 11 * pixel);
  const offset = size / 2 + 7 * pixel;
  for (const [corner, signX, signY] of [['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1], ['se', 1, 1]]) {
    const left = signX < 0 ? x : x + width;
    const top = signY < 0 ? y : y + height;
    const rotate = svg('g', { transform: `translate(${left + signX * offset} ${top + signY * offset}) scale(${pixel})`,
      class: drag?.rotate === corner ? 'rotation-handle active' : 'rotation-handle' });
    const title = svg('title');
    title.textContent = 'Drag to rotate. Hold Shift to snap to 15°.';
    rotate.append(title, svg('circle', { r: 13, class: 'rotation-hit', 'data-rotate': corner, 'data-item': item.id }),
      svg('circle', { r: 10, class: 'rotation-symbol rotation-disc' }),
      svg('path', { d: 'M5 -5v4H1m4 0a5 5 0 1 0 0 3', class: 'rotation-symbol rotation-arrow' }));
    handles.append(rotate, svg('rect', { x: left - size / 2, y: top - size / 2, width: size, height: size,
      class: 'resize-handle', 'data-handle': corner, 'data-item': item.id }));
  }
  return handles;
}

function inkGroups({ strokes, passes }) {
  if (!passes?.length) return [{ strokes }];
  let start = 0;
  return passes.map(pass => {
    const group = { ...pass, strokes: strokes.slice(start, start + pass.count) };
    start += pass.count;
    return group;
  });
}

function previewInkGroups(drawing) {
  const groups = inkGroups(drawing);
  const choice = byId('ink-preview').value;
  const selectedGroup = groups.find(({ code }) => code === choice);
  return selectedGroup ? [selectedGroup] : groups;
}

function previewDrawingView(drawing) {
  const groups = previewInkGroups(drawing);
  const strokes = groups.length === 1 ? groups[0].strokes : drawing.strokes;
  return drawingView(strokes, project.wall.span);
}

function inkPath(strokes, code, className = 'pen-stroke', color) {
  return svg('path', {
    d: pathPreview(strokes), class: className,
    ...(color ? { stroke: color, 'data-marker': code, 'vector-effect': 'non-scaling-stroke' } :
      code ? { 'data-ink': code } : { 'vector-effect': 'non-scaling-stroke' }),
  });
}

function board() {
  const stage = byId('board');
  if (!stage || !project) return;
  const wall = project.wall;
  const box = opening(wall);
  const photo = mode === 'layout' && project.background?.visible ? project.background : null;
  const pad = wall.span * 0.062;
  const pinRadius = pad * 0.125;
  const topInset = pinRadius + pad * 0.035;
  const view = viewport || [-wall.span / 2 - pad, -topInset, wall.span + pad * 2, wall.drop + pad + topInset];
  stage.setAttribute('viewBox', view.join(' '));
  const defs = svg('defs');
  const mask = svg('clipPath', { id: 'drawing-window' });
  const printable = { x: box.left, y: box.top, width: box.width, height: box.bottom - box.top };
  appendRect(mask, printable, '');
  defs.append(mask);
  const layers = svg('g');
  appendRect(layers, { x: -wall.span / 2, y: 0, width: wall.span, height: wall.drop }, 'reserved');
  appendRect(layers, printable, 'drawing-paper');
  const artworkLayer = svg('g', { 'clip-path': 'url(#drawing-window)' });
  if (mode === 'preview') {
    const drawing = sliderDrawing ?? rendered;
    if (drawing) {
      if (project.mode === 'cmyk-zigzag') artworkLayer.classList.add('zigzag-preview');
      for (const group of previewInkGroups(drawing)) {
        if (byId('show-travel').checked) {
          layers.append(svg('path', { d: pathPreview(travelMoves(group.strokes, drawingHome(box))), class: 'pen-travel', 'vector-effect': 'non-scaling-stroke' }));
        }
        artworkLayer.append(inkPath(group.strokes, group.code, 'pen-stroke', group.color));
      }
    }
  } else {
    const grid = svg('pattern', { id: 'canvas-grid', width: 50, height: 50, patternUnits: 'userSpaceOnUse' });
    grid.append(svg('path', { d: 'M50 0H0V50', class: 'gridline', 'vector-effect': 'non-scaling-stroke' }));
    defs.append(grid);
    layers.append(svg('rect', { ...printable, fill: 'url(#canvas-grid)' }));
    for (const artwork of project.items) {
      const geometry = imagePlacement(artwork, wall);
      artworkLayer.append(svg('image', { ...geometry, href: imageFor(artwork), 'pointer-events': 'none' }));
      artworkLayer.append(svg('rect', { ...geometry, 'data-item': artwork.id, class: 'art-hit' }));
    }
  }
  layers.append(artworkLayer);
  if (photo) {
    const placement = imagePlacement(photo, wall);
    layers.append(svg('image', { ...placement, href: imageFor(photo), opacity: photo.opacity / 100,
      'pointer-events': 'none' }));
    if (aligningBackground) appendRect(layers, { ...placement, 'data-item': photo.id }, 'art-hit');
    const boundary = `M${-wall.span / 2} 0H${wall.span / 2}V${wall.drop}H${-wall.span / 2}Z`;
    const window = `M${box.left} ${box.top}H${box.right}V${box.bottom}H${box.left}Z`;
    layers.append(svg('path', { d: `${boundary} ${window}`, class: 'photo-exclusions', 'fill-rule': 'evenodd',
      opacity: photo.opacity / 100 }));
  }
  const guides = svg('g', { 'pointer-events': 'none', opacity: photo?.opacity ? 0.8 : 1 });
  appendRect(guides, printable, 'opening-edge');
  guides.append(svg('line', { x1: -wall.span / 2, x2: wall.span / 2, y1: 0, y2: 0, class: 'pin-line' }));
  const pinLabel = svg('text', { x: 0, y: pad * 0.54, 'font-size': pad * 0.34, class: 'pin-label' });
  pinLabel.textContent = `${units(wall.span)} between pins`;
  guides.append(pinLabel);
  for (const x of [-wall.span / 2, wall.span / 2]) guides.append(svg('circle', { cx: x, cy: 0, r: pinRadius, class: 'pin' }));
  layers.append(guides);
  const item = mode === 'layout' && (aligningBackground ? photo : project.items.find(entry => entry.id === selected));
  if (item) {
    const matrix = stage.getScreenCTM();
    const scale = (matrix && Math.hypot(matrix.a, matrix.b)) || (stage.getBoundingClientRect().width || 600) / view[2];
    layers.append(imageHandles(item, wall, 1 / scale));
  }
  stage.replaceChildren(defs, layers);
  byId('board-empty').hidden = project.items.length > 0 || Boolean(photo);
  byId('canvas-size').textContent = `${units(box.width)} × ${units(box.bottom - box.top)} drawable`;
}

function coordinates(event) {
  const position = new DOMPoint(event.clientX, event.clientY);
  return position.matrixTransform(byId('board').getScreenCTM().inverse());
}

function beginDrag(event) {
  if (event.button !== 0 || mode !== 'layout') return;
  const { item: id, handle: corner, rotate } = event.target.dataset;
  const photo = aligningBackground;
  const item = photo ? project.background : project.items.find(entry => entry.id === id);
  if (!item || item.id !== id) return;
  const start = coordinates(event);
  const geometry = frame(item, project.wall);
  drag = { item, start, geometry, rotation: rotationFor(item, geometry), pointer: event.pointerId, corner, rotate, photo };
  const stage = byId('board');
  stage.setPointerCapture(event.pointerId);
  if (rotate) stage.classList.add('rotating');
  if (!photo) {
    selected = item.id;
    artRows();
  }
  board();
}

function resizeArtwork({ item, geometry, rotation, corner }, dx, dy) {
  const { cx, cy, cos, sin } = rotation;
  const signX = corner.endsWith('w') ? -1 : 1;
  const signY = corner.startsWith('n') ? -1 : 1;
  const alongX = cos * dx + sin * dy;
  const alongY = -sin * dx + cos * dy;
  const change = (signX * alongX + signY * alongY / item.ratio) / (1 + 1 / item.ratio ** 2);
  const width = Math.max(2, Math.min(project.wall.span * 50, geometry.width + change));
  const height = width / item.ratio;
  const shiftX = signX * (width - geometry.width) / 2;
  const shiftY = signY * (height - geometry.height) / 2;
  item.width = width;
  item.x = cx + cos * shiftX - sin * shiftY - width / 2;
  item.bottom = project.wall.drop - (cy + sin * shiftX + cos * shiftY + height / 2);
}

function moveDrag(event) {
  if (!drag || drag.pointer !== event.pointerId) return;
  const point = coordinates(event);
  const { item, start, geometry, rotation, corner, rotate } = drag;
  const dx = point.x - start.x, dy = point.y - start.y;
  if (Math.abs(dx) + Math.abs(dy) < 0.01) return;
  drag.moved = true;
  if (rotate) {
    const { cx, cy } = rotation;
    const delta = Math.atan2(point.y - cy, point.x - cx) - Math.atan2(start.y - cy, start.x - cx);
    const angle = rotation.angle + delta * 180 / Math.PI;
    const snapped = event.shiftKey ? Math.round(angle / 15) * 15 : angle;
    item.rotation = ((snapped % 360) + 360) % 360;
  } else if (corner) {
    resizeArtwork(drag, dx, dy);
  } else {
    item.x = geometry.x + dx;
    item.bottom = project.wall.drop - geometry.y - geometry.height - dy;
  }
  board();
}

function endDrag() {
  if (drag?.rotate) {
    byId('board').classList.remove('rotating');
    const symbol = byId('board').querySelector('.rotation-handle.active');
    symbol?.classList.remove('active');
  }
  if (drag?.moved) {
    if (drag.photo) persist();
    else changed();
  }
  drag = null;
}

const canvasZoomFactor = 1.18;

function shiftedView(stage, dx, dy) {
  const base = stage.viewBox.baseVal;
  const inverse = stage.getScreenCTM().inverse();
  return [base.x + inverse.a * dx + inverse.c * dy, base.y + inverse.b * dx + inverse.d * dy, base.width, base.height];
}

function wheelView(event, stage, span) {
  if (!event.deltaX && !event.deltaY) return null;
  event.preventDefault();
  if (event.ctrlKey) {
    if (!event.deltaY) return null;
    const focus = new DOMPoint(event.clientX, event.clientY).matrixTransform(stage.getScreenCTM().inverse());
    return zoomView(stage.viewBox.baseVal, focus, event.deltaY > 0 ? canvasZoomFactor : 1 / canvasZoomFactor, span);
  }
  const pixels = dimension => event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? dimension : 1;
  return shiftedView(stage, event.deltaX * pixels(stage.clientWidth), event.deltaY * pixels(stage.clientHeight));
}

function moveViewport(event) {
  if (drag) { event.preventDefault(); return; }
  const stage = byId('board');
  const next = wheelView(event, stage, project.wall.span);
  if (!next) return;
  fitPreviewWhenReady = false;
  viewport = next;
  if (event.ctrlKey) board();
  else stage.setAttribute('viewBox', next.join(' '));
}

function refreshActions() {
  if (!project || !byId('print')) return;
  const markerPreview = project.mode === 'marker-palette' && !canPrintMarkerPalette();
  byId('marker-preview-only').hidden = !markerPreview;
  byId('finalize').disabled = !!sliderEdit || !project.items.length || project.finalized;
  byId('finalize').textContent = project.finalized ? 'Finalized' : 'Finalize';
  byId('print').disabled = !!sliderEdit || markerPreview || !project.finalized || !canOpenPrint();
  byId('print').title = markerPreview ? 'Printing in this mode needs a controller update' :
    project.finalized ? (canOpenPrint() ? 'Start a new print for this project' : 'Waiting for the bot to be ready') : 'Finalize the project first';
  byId('export-job').disabled = !!sliderEdit || !rendered?.commands;
  refreshPreviewStats();
}

function refreshPreviewStats() {
  const drawing = sliderDrawing ?? rendered;
  byId('fit-image').disabled = mode === 'preview' ? !drawing?.strokes.length : !artworkView(project.items, project.wall);
  const panel = byId('preview-stats');
  panel.hidden = mode !== 'preview' || !drawing?.strokes.length;
  byId('preview-runtime').hidden = panel.hidden;
  byId('route-options').hidden = panel.hidden;
  byId('route-legend').hidden = !byId('show-travel').checked;
  const passes = drawing?.passes ?? [];
  byId('ink-preview-field').hidden = panel.hidden || !passes.length;
  const picker = byId('ink-preview');
  const labels = passes.map((pass, index) => `${index + 1}. ${pass.name ?? CMYK_INKS.find(ink => ink.code === pass.code)?.name ?? pass.code}`);
  if (picker.options.length !== passes.length + 1 || passes.some((pass, index) =>
    picker.options[index + 1].value !== pass.code || picker.options[index + 1].text !== labels[index])) {
    const selected = picker.value;
    picker.replaceChildren(new Option('All passes', ''), ...passes.map(({ code }, index) => new Option(labels[index], code)));
    picker.value = passes.some(pass => pass.code === selected) ? selected : '';
  }
  if (panel.hidden) return;
  const { drawMm, travelMm } = drawing.measures;
  const distance = mm => mm < 1000 ? `${mm.toLocaleString(undefined, { maximumFractionDigits: 1 })} mm` :
    `${(mm / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} m`;
  byId('draw-distance').textContent = distance(drawMm);
  byId('travel-distance').textContent = distance(travelMm);
  byId('total-distance').textContent = distance(drawMm + travelMm);

  const seconds = estimateRunSeconds(drawing.measures, byId('speed').valueAsNumber, botPulleyDiameter(), readTravelSettings());
  const time = byId('draw-time');
  if (seconds < 59.5) {
    time.textContent = `${Math.max(1, Math.round(seconds))} s`;
  } else {
    const minutes = Math.round(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const parts = [];
    if (hours) parts.push(`${hours} h`);
    if (minutes % 60) parts.push(`${minutes % 60} min`);
    time.textContent = parts.join(' ');
  }
}

function readTravelSettings() {
  return { enabled: byId('accelerated-travel').checked, useMotorLimit: byId('travel-motor-limit').checked, speed: byId('travel-speed').valueAsNumber,
    minMotorRate: byId('travel-min-rate').valueAsNumber, maxMotorRate: byId('travel-max-rate').valueAsNumber,
    acceleration: byId('travel-acceleration').valueAsNumber };
}

function bindTravelSettings() {
  const saved = { ...DEFAULT_TRAVEL, ...project.travel };
  const enable = byId('accelerated-travel');
  const motorLimit = byId('travel-motor-limit');
  const fields = byId('travel-settings');
  enable.checked = saved.enabled;
  motorLimit.checked = saved.useMotorLimit;
  byId('travel-motor-limit-label').hidden = saved.useMotorLimit;
  fields.hidden = !enable.checked;
  const save = () => {
    project.travel = readTravelSettings();
    changed({ geometry: false });
    refreshPreviewStats();
  };
  for (const [name, suffix] of [['speed', ' mm/s'], ['acceleration', ' mm/s²']]) {
    const input = byId(`travel-${name}`);
    const output = byId(`travel-${name}-value`);
    input.min = TRAVEL_LIMITS[name].min;
    input.max = TRAVEL_LIMITS[name].max;
    input.value = saved[name];
    const update = () => {
      output.value = `${input.value}${suffix}`;
      input.setAttribute('aria-valuetext', output.value);
    };
    update();
    input.addEventListener('input', () => { update(); refreshPreviewStats(); });
    input.addEventListener('change', save);
  }
  const draw = byId('speed');
  const minRate = byId('travel-min-rate');
  const maxRate = byId('travel-max-rate');
  minRate.min = draw.value;
  minRate.max = maxRate.max = TRAVEL_LIMITS.maxMotorRate;
  minRate.value = saved.minMotorRate || draw.value;
  maxRate.min = minRate.value;
  maxRate.value = saved.maxMotorRate;
  const updateMotorRates = () => {
    // Preserve the ordering between drawing speed and both travel speeds.
    minRate.min = draw.value;
    maxRate.min = minRate.value;
    for (const input of [minRate, maxRate]) {
      const label = `${input.value} steps/s`;
      byId(`${input.id}-value`).value = label;
      input.setAttribute('aria-valuetext', label);
    }
    refreshPreviewStats();
  };
  updateMotorRates();
  for (const input of [minRate, maxRate]) {
    input.addEventListener('input', updateMotorRates);
    input.addEventListener('change', save);
  }
  draw.addEventListener('input', updateMotorRates);
  const updateMotorLimit = () => { byId('travel-speed').closest('label').hidden = motorLimit.checked; };
  updateMotorLimit();
  motorLimit.addEventListener('change', () => { updateMotorLimit(); save(); });
  enable.addEventListener('change', () => { fields.hidden = !enable.checked; save(); });
}

function refreshModeFields() {
  const details = byId('generation-settings');
  if (details.dataset.mode === project.mode) return;
  details.dataset.mode = project.mode;
  const fields = generationSettings[project.mode] ?? [];
  const options = generationOptions(project);
  details.hidden = fields.length === 0;
  const list = byId('mode-fields');
  list.replaceChildren();
  for (const field of fields) {
    const { key, label, value, min, max, step, unit, zero } = field;
    const checkbox = typeof value === 'boolean';
    const row = $('label', '', checkbox ? 'check-field' : 'field');
    const input = $('input');
    input.id = `mode-option-${key}`;
    row.htmlFor = input.id;
    const writeSetting = (target, value) => {
      target.generation ??= {};
      target.generation[target.mode] ??= {};
      target.generation[target.mode][key] = value;
    };
    if (checkbox) {
      input.type = 'checkbox';
      input.checked = options[key];
      row.append(input, label);
    } else {
      const output = $('output');
      output.setAttribute('aria-hidden', 'true');
      input.type = 'range';
      input.min = min;
      input.max = max;
      input.step = step ?? 1;
      input.value = options[key];
      const updateValue = () => {
        output.value = (!input.valueAsNumber && zero) || `${input.value}${unit ?? ''}`;
        input.setAttribute('aria-valuetext', output.value);
      };
      input.addEventListener('input', () => {
        updateValue();
        const value = input.valueAsNumber;
        updateSliderPreview(draft => writeSetting(draft, value));
      });
      row.append(label, output, input);
      updateValue();
    }
    input.addEventListener('change', () => {
      writeSetting(project, checkbox ? input.checked : input.valueAsNumber);
      changed({ keepPreview: !checkbox });
    });
    list.append(row);
  }
}

function updateProjectMarkers(markers) {
  project.markers = markers;
  byId('project-marker-count').textContent = `· ${markers.length} selected`;
  changed();
}

function refreshProjectMarkers() {
  const field = byId('project-markers');
  field.hidden = project.mode !== 'marker-palette';
  if (field.hidden) return;

  const selected = new Map((project.markers ?? []).map(marker => [marker.id, marker]));
  const choices = new Map(markerCatalog.map(marker => [marker.id, marker]));
  for (const [id, marker] of selected) choices.set(id, marker);
  byId('project-marker-count').textContent = `· ${selected.size} selected`;
  byId('select-all-markers').disabled = !markerCatalog.length;
  byId('compare-markers').disabled = !markerCatalog.length || !project.items.length;
  const list = byId('project-marker-list');
  list.replaceChildren();
  if (!choices.size) list.append($('p', 'Add markers in the Colors tab.', 'muted'));
  for (const marker of [...choices.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const row = $('label', '', 'check-field marker-choice');
    const input = $('input');
    input.type = 'checkbox';
    input.checked = selected.has(marker.id);
    input.addEventListener('change', () => {
      const others = project.markers.filter(entry => entry.id !== marker.id);
      updateProjectMarkers(input.checked ? [...others, marker] : others);
    });
    row.append(input, markerSwatch(marker.color, 'marker-swatch'), marker.name);
    list.append(row);
  }
}

function renderPaletteChoices(results, source, choices, use) {
  const original = $('article', '', 'palette-result');
  source.setAttribute('role', 'img');
  source.setAttribute('aria-label', 'Original artwork in the drawable area');
  original.append($('h3', 'Original'), source);
  results.replaceChildren(original);
  for (const choice of choices) {
    const { count, used } = choice;
    const label = `${count} ${count === 1 ? 'marker' : 'markers'}`;
    const card = $('article', '', 'palette-result');
    card.append($('h3', label));
    results.append(card);
    if (!choice.canvas) {
      card.append($('p', 'The finalists at this count produced no visible strokes.', 'muted'));
      continue;
    }
    const swaps = used - 1;
    const names = choice.markers.map(marker => marker.name).join(', ');
    choice.canvas.setAttribute('role', 'img');
    choice.canvas.setAttribute('aria-label', `${label} with ${names}`);
    const swatches = $('div', '', 'palette-swatches');
    for (const marker of choice.markers) swatches.append(markerSwatch(marker.color, 'marker-swatch'));
    const apply = button('Use palette', () => use(choice.markers), 'small');
    apply.setAttribute('aria-label', `Use ${count}-marker palette`);
    const active = used === count ? '' : `${used} of ${count} markers used · `;
    card.append(choice.canvas, $('p', `${active}${swaps} ${swaps === 1 ? 'swap' : 'swaps'}`),
      $('p', `Color error ${choice.error.toFixed(1)}`, 'muted'), swatches, $('p', names, 'muted'), apply);
  }
}

function openPaletteComparison() {
  const target = project;
  const view = modal(`<section class="palette-comparison"><div class="modal-head"><h2 id="modal-title">Compare marker palettes</h2><button data-close type="button" aria-label="Close">×</button></div>
    <form class="palette-form"><label class="field">Maximum markers<input name="limit" type="number" min="1" step="1" required></label><button type="submit">Compare</button></form>
    <p class="muted">The lowest-error finalist at each count is shown. Lower color error is closer to the original. Previews use estimated 2 mm strokes.</p>
    <p data-status role="status"></p><div class="palette-results"></div></section>`);
  const dialog = byId('modal');
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  pageLifetime.signal.addEventListener('abort', () => controller.abort(), { once: true, signal: controller.signal });
  const { signal } = controller;
  const form = view.querySelector('form');
  const input = form.elements.limit;
  const compare = form.querySelector('[type="submit"]');
  const status = view.querySelector('[data-status]');
  const results = view.querySelector('.palette-results');
  input.max = markerCatalog.length;
  input.value = Math.min(6, markerCatalog.length);

  async function run() {
    compare.disabled = true;
    input.disabled = true;
    results.replaceChildren();
    status.textContent = 'Reading the artwork…';
    try {
      const result = await compareMarkerPalettes(structuredClone(target), markerCatalog, input.valueAsNumber, {
        signal, progress: message => { status.textContent = message; },
      });
      if (signal.aborted || project !== target) return;
      renderPaletteChoices(results, result.source, result.choices, markers => {
        if (signal.aborted || project !== target) return;
        closeModal();
        updateProjectMarkers(markers);
        refreshProjectMarkers();
        setMode('preview');
      });
      status.textContent = !result.choices.some(choice => choice.canvas) ? 'These markers produced no visible strokes.' :
        result.exact ? 'All combinations within the limit were scored. The finalists were compared as rendered pen paths.' :
        'Promising combinations from this larger library were scored and the finalists were compared as rendered pen paths.';
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) {
        compare.disabled = false;
        input.disabled = false;
      }
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); if (!compare.disabled) run(); });
  run();
}

function refreshEditor() {
  byId('project-wall').textContent = `${project.wall.name} · ${units(project.wall.span)} between pins`;
  const generation = byId('drawing-mode');
  generation.querySelector('[value="path"]').disabled = project.items.some(item => item.image);
  generation.value = project.mode;
  byId('line-settings').hidden = !['zigzag', 'hatch', 'cmyk', 'cmyk-zigzag', 'marker-palette'].includes(project.mode);
  refreshModeFields();
  refreshBackgroundControls();
  refreshProjectMarkers();
  byId('spacing-value').value = `${project.spacing} mm`;
  byId('speed-value').value = `${project.speed} steps/s`;
  if (!rendered) byId('drawing-summary').textContent = 'Open Pen preview to generate the drawing.';
  artRows();
  board();
  refreshActions();
}

function showPreview(result) {
  if (fitPreviewWhenReady) {
    viewport = previewDrawingView(result);
    fitPreviewWhenReady = false;
  }
  const label = result.strokes.length ? `${result.strokes.length.toLocaleString()} strokes` : 'No printable strokes';
  byId('canvas-status').textContent = label;
  byId('drawing-summary').textContent = result.note ? `${label}. ${result.note}` : label;
  refreshActions();
  board();
}

function generatePreview(snapshotForRender) {
  const work = previewWork.then(() => {
    const snapshot = snapshotForRender();
    if (snapshot) return generate(snapshot);
  });
  previewWork = work.then(() => {}, () => {});
  return work;
}

function updateSliderPreview(apply) {
  if (mode !== 'preview' || !project.items.length) return;
  if (!sliderEdit) {
    sliderEdit = { apply };
    refreshActions();
  } else sliderEdit.apply = apply;
  redrawSliderPreview(sliderEdit);
}

async function redrawSliderPreview(edit) {
  if (edit.running) return;
  edit.running = true;
  try {
    // Group nearby pointer events and sample the latest value when the renderer is free.
    await new Promise(resolve => setTimeout(resolve, 90));
    const drawing = await generatePreview(() => {
      if (edit !== sliderEdit) return;
      const apply = edit.apply;
      edit.apply = null;
      const draft = structuredClone(project);
      apply(draft);
      return draft;
    });
    if (edit !== sliderEdit) return;
    sliderDrawing = drawing;
    showPreview(drawing);
  } catch (error) {
    if (edit === sliderEdit) byId('canvas-status').textContent = error.message;
  } finally {
    edit.running = false;
    if (edit === sliderEdit && edit.apply) redrawSliderPreview(edit);
  }
}

async function preview() {
  if (rendered) return rendered;
  if (generating?.revision === revision) return generating.promise;
  const target = project;
  const current = revision;
  byId('canvas-status').textContent = 'Generating preview…';
  const promise = (async () => {
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    const stillCurrent = () => project === target && revision === current;
    const result = await generatePreview(() => stillCurrent() ? structuredClone(target) : null);
    if (!stillCurrent()) throw new Error('The project changed. Generate the preview again.');
    rendered = result;
    if (!sliderEdit) sliderDrawing = null;
    if (!sliderDrawing) showPreview(result);
    return result;
  })();
  generating = { revision: current, promise };
  try { return await promise; }
  catch (error) {
    if (project === target && revision === current) byId('canvas-status').textContent = error.message;
    throw error;
  } finally {
    if (generating?.promise === promise) generating = null;
  }
}

function setMode(view) {
  if (mode !== view) {
    mode = view;
    sliderEdit = sliderDrawing = null;
    if (view === 'preview') aligningBackground = false;
    fitPreviewWhenReady = view === 'preview' && !rendered && project.items.length > 0;
    viewport = view === 'preview' && rendered ? previewDrawingView(rendered) : null;
  }
  for (const name of ['layout', 'preview']) byId(`${name}-view`).setAttribute('aria-pressed', String(name === mode));
  byId('canvas-status').textContent = '';
  refreshBackgroundControls();
  board();
  refreshActions();
  if (view === 'preview' && project.items.length) preview().catch(error => notice(error.message));
}

async function editProject(id, token) {
  const [entry, markers] = await Promise.all([records.get('projects', id), records.listMarkers().catch(() => [])]);
  if (token !== route) return;
  if (!entry) { location.hash = 'projects'; return; }
  project = entry;
  markerCatalog = markers;
  if (project.mode === 'marker-palette') project.markers ??= markers;
  selected = project.items.at(-1)?.id;
  main.replaceChildren(byId('editor-template').content.cloneNode(true));
  byId('project-name').value = project.name;
  byId('project-name').addEventListener('change', event => {
    project.name = event.target.value.trim() || project.name;
    event.target.value = project.name;
    persist();
  });
  byId('add-artwork').addEventListener('click', () => byId('artwork-files').click());
  byId('empty-import').addEventListener('click', () => byId('artwork-files').click());
  byId('artwork-files').addEventListener('change', event => {
    importFiles([...event.target.files]);
    event.target.value = '';
  });
  bindBackgroundControls();
  const wrapper = byId('board-wrap');
  wrapper.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    wrapper.classList.add('drop-hover');
  });
  wrapper.addEventListener('dragleave', () => wrapper.classList.remove('drop-hover'));
  wrapper.addEventListener('drop', event => {
    event.preventDefault();
    wrapper.classList.remove('drop-hover');
    if (event.dataTransfer.files.length) importFiles([...event.dataTransfer.files]);
  });
  byId('board').addEventListener('pointerdown', beginDrag);
  byId('board').addEventListener('pointermove', moveDrag);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) byId('board').addEventListener(name, endDrag);
  wrapper.addEventListener('wheel', moveViewport, { passive: false });
  byId('fit-view').addEventListener('click', () => {
    fitPreviewWhenReady = false;
    viewport = null;
    board();
  });
  byId('fit-image').addEventListener('click', () => {
    const drawing = sliderDrawing ?? rendered;
    const view = mode === 'preview' ? drawing && previewDrawingView(drawing) : artworkView(project.items, project.wall);
    if (!view) return;
    viewport = view;
    board();
  });
  byId('apply-wall').addEventListener('click', changeWall);
  byId('layout-view').addEventListener('click', () => setMode('layout'));
  byId('preview-view').addEventListener('click', () => setMode('preview'));
  byId('show-travel').addEventListener('change', () => { board(); refreshPreviewStats(); });
  byId('ink-preview').addEventListener('change', board);
  byId('drawing-mode').addEventListener('change', event => {
    project.mode = event.target.value;
    if (project.mode === 'marker-palette') project.markers ??= markerCatalog;
    changed();
    refreshEditor();
  });
  byId('select-all-markers').addEventListener('click', () => { updateProjectMarkers(markerCatalog); refreshProjectMarkers(); });
  byId('clear-markers').addEventListener('click', () => { updateProjectMarkers([]); refreshProjectMarkers(); });
  byId('compare-markers').addEventListener('click', openPaletteComparison);
  for (const key of ['spacing', 'speed']) {
    const input = byId(key);
    const output = byId(`${key}-value`);
    input.value = project[key];
    input.addEventListener('input', () => {
      output.value = `${input.value}${key === 'speed' ? ' steps/s' : ' mm'}`;
      if (key === 'spacing') {
        const spacing = input.valueAsNumber;
        updateSliderPreview(draft => { draft.spacing = spacing; });
      }
    });
    input.addEventListener('change', () => {
      project[key] = input.valueAsNumber;
      if (key === 'speed' && project.travel) project.travel = readTravelSettings();
      changed({ geometry: key === 'spacing', keepPreview: key === 'spacing' });
    });
  }
  bindTravelSettings();
  byId('finalize').addEventListener('click', async () => {
    const current = revision;
    setMode('preview');
    try {
      const file = await preview();
      if (sliderEdit) return;
      if (current !== revision || !file.commands) return notice('Place artwork with visible strokes before finalizing.');
      project.finalized = true;
      project.thumbnail = file.passes?.length ? '' : pathPreview(file.strokes.slice(0, 600));
      await persist();
      refreshActions();
    } catch (error) { notice(error.message); }
  });
  byId('print').addEventListener('click', async () => {
    const current = revision;
    try {
      const drawing = await preview();
      if (!sliderEdit && current === revision && drawing.commands && project.finalized) printProject(structuredClone(project), drawing);
    } catch (error) { notice(error.message); }
  });
  byId('export-job').addEventListener('click', () => {
    if (sliderEdit || !rendered?.commands) return;
    const url = URL.createObjectURL(new Blob([rendered.commands], { type: 'text/plain' }));
    const link = $('a');
    link.href = url;
    link.download = `${project.name.replace(/[^\w -]/g, '_')}-commands.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  refreshEditor();
}

function liveViewControls(stage, wallView, fitDrawing, span, signal) {
  function show(view) {
    if (view) stage.setAttribute('viewBox', view.join(' '));
  }
  function zoom(factor) {
    const view = stage.viewBox.baseVal;
    show(zoomView(view, { x: view.x + view.width / 2, y: view.y + view.height / 2 }, factor, span));
  }

  const controls = $('div', '', 'live-view-controls');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Live Print view');
  const zoomOut = button('−', () => zoom(canvasZoomFactor));
  zoomOut.setAttribute('aria-label', 'Zoom out');
  const zoomIn = button('+', () => zoom(1 / canvasZoomFactor));
  zoomIn.setAttribute('aria-label', 'Zoom in');
  const fit = button('Fit drawing', () => show(fitDrawing), 'quiet');
  fit.disabled = !fitDrawing;
  controls.append(zoomOut, zoomIn, fit, button('Fit wall', () => show(wallView), 'quiet'));

  stage.addEventListener('wheel', event => show(wheelView(event, stage, span)), { passive: false, signal });
  let pointer;
  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointer) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    stage.setPointerCapture(pointer.id);
    stage.classList.add('panning');
  }, { signal });
  stage.addEventListener('pointermove', event => {
    if (pointer?.id !== event.pointerId) return;
    show(shiftedView(stage, pointer.x - event.clientX, pointer.y - event.clientY));
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }, { signal });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stage.addEventListener(name, event => {
      if (pointer?.id !== event.pointerId) return;
      pointer = undefined;
      stage.classList.remove('panning');
    }, { signal });
  }
  const directions = new Map([['ArrowLeft', [-48, 0]], ['ArrowRight', [48, 0]], ['ArrowUp', [0, -48]], ['ArrowDown', [0, 48]]]);
  stage.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const direction = directions.get(event.key);
    if (direction) show(shiftedView(stage, ...direction));
    else if (event.key === '+' || event.key === '=') zoom(1 / canvasZoomFactor);
    else if (event.key === '-') zoom(canvasZoomFactor);
    else return;
    event.preventDefault();
  }, { signal });
  return controls;
}

function liveFullscreenButton(viewer, signal) {
  let fillWindow = false;
  const nativeFullscreen = () => document.fullscreenElement === viewer;
  const entrance = button('Full screen', async () => {
    if (nativeFullscreen()) {
      await document.exitFullscreen().catch(() => {});
    } else if (fillWindow) {
      fillWindow = false;
    } else {
      try {
        if (document.fullscreenEnabled && viewer.requestFullscreen) {
          await viewer.requestFullscreen();
          if (signal.aborted && nativeFullscreen()) await document.exitFullscreen();
        } else {
          fillWindow = true;
        }
      } catch {
        fillWindow = !signal.aborted;
      }
    }
    if (!signal.aborted) refresh();
  }, 'live-fullscreen');

  function refresh() {
    const fullscreen = fillWindow || nativeFullscreen();
    viewer.classList.toggle('fullscreen', fullscreen);
    viewer.classList.toggle('fill-window', fillWindow);
    entrance.textContent = fullscreen ? 'Exit full screen' : 'Full screen';
  }

  document.addEventListener('fullscreenchange', refresh, { signal });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !fillWindow) return;
    fillWindow = false;
    refresh();
    event.preventDefault();
  }, { signal });
  signal.addEventListener('abort', () => {
    if (nativeFullscreen()) document.exitFullscreen().catch(() => {});
  }, { once: true });
  return entrance;
}

function livePrintCanvas(run, signal) {
  const { wall, strokes } = run;
  const box = opening(wall);
  const home = drawingHome(box, run.homeY);
  const pad = wall.span * 0.06;
  const bottom = Math.max(wall.drop, home[1]);
  const wallView = [-wall.span / 2 - pad, -pad, wall.span + 2 * pad, bottom + 2 * pad];
  const stage = svg('svg', { viewBox: wallView.join(' '), tabindex: 0,
    class: 'live-wall', role: 'img', 'aria-label': 'Live drawing canvas. Use arrow keys to pan and plus or minus to zoom.' });
  appendRect(stage, { x: box.left, y: box.top, width: box.width, height: box.bottom - box.top }, 'drawing-paper');
  for (const group of inkGroups(run)) stage.append(inkPath(group.strokes, group.code, 'pen-stroke live-ghost'));
  const completed = svg('g');
  const active = svg('path', { class: 'pen-stroke', 'vector-effect': 'non-scaling-stroke' });
  stage.append(completed, active);
  const size = wall.span * 0.035;
  const pins = [-wall.span / 2, wall.span / 2];
  const belts = pins.map(x => svg('line', { x1: x, y1: 0, class: 'live-belt', 'vector-effect': 'non-scaling-stroke' }));
  stage.append(...belts, ...pins.map(x => svg('circle', { cx: x, cy: 0, r: size * 0.18, class: 'pin' })));
  const carriage = svg('g');
  const tip = svg('circle', { r: size * 0.17, class: 'live-tip' });
  carriage.append(svg('rect', { x: -size / 2, y: -size / 2, width: size, height: size, rx: size / 5, class: 'live-carriage' }), tip);
  stage.append(carriage);
  const controls = liveViewControls(stage, wallView, drawingView(strokes, wall.span), wall.span, signal);

  const { moves, finishedAt } = printTimeline(strokes, home, run.passes);
  const strokeInk = run.passes?.flatMap(({ code, count }) => Array(count).fill(code));
  const swatches = new Map(run.passes?.filter(pass => pass.color).map(pass => [pass.code, pass.color]));
  let painted = 0;
  let cursor = 0;
  let pendingFrame;
  let hasSample = false;
  function renderAt(value, penDown) {
    cursor = value;
    const finished = value === moves.length;
    const ordinal = Math.min(Math.floor(value), moves.length - 1);
    const move = moves[ordinal];
    const fraction = finished ? 1 : value - ordinal;
    const x = move.from[0] + fraction * (move.to[0] - move.from[0]);
    const y = move.from[1] + fraction * (move.to[1] - move.from[1]);
    carriage.setAttribute('transform', `translate(${x} ${y})`);
    tip.classList.toggle('down', Boolean(!finished && penDown));
    for (const [index, belt] of belts.entries()) {
      belt.setAttribute('x2', x + (index ? 1 : -1) * size * 0.43);
      belt.setAttribute('y2', y - size * 0.3);
    }
    while (painted < strokes.length && value >= finishedAt[painted]) {
      const code = strokeInk?.[painted];
      const newInk = [];
      do newInk.push(strokes[painted++]);
      while (painted < strokes.length && value >= finishedAt[painted] && strokeInk?.[painted] === code);
      completed.append(inkPath(newInk, code, 'pen-stroke', swatches.get(code)));
    }
    const partial = move.vertex ? [...strokes[move.stroke].slice(0, move.vertex), [x, y]] : [];
    const color = swatches.get(move.ink);
    if (color) {
      active.setAttribute('stroke', color);
      active.setAttribute('data-marker', move.ink);
    } else if (move.ink) {
      active.setAttribute('data-ink', move.ink);
      active.removeAttribute('vector-effect');
    }
    active.setAttribute('d', partial.length ? pathPreview([partial]) : '');
  }
  renderAt(0, false);

  function update(sample, terminal) {
    const target = sample.state === 'complete' ? moves.length : Math.max(cursor, Math.min(moves.length, sample.move + sample.fraction));
    cancelAnimationFrame(pendingFrame);
    if (!hasSample || terminal || target === cursor) renderAt(target, sample.penDown);
    else {
      const from = cursor;
      const start = performance.now();
      const frame = now => {
        const fraction = Math.min(1, (now - start) / 1200);
        renderAt(from + (target - from) * fraction, sample.penDown);
        if (fraction < 1) pendingFrame = requestAnimationFrame(frame);
      };
      pendingFrame = requestAnimationFrame(frame);
    }
    hasSample = true;
  }
  const cancel = () => cancelAnimationFrame(pendingFrame);
  signal.addEventListener('abort', cancel, { once: true });
  return { stage, controls, update, cancel };
}

function liveMarkerControls(target, job, findMarker, signal) {
  const section = $('section', '', 'live-marker-change');
  const title = $('h2');
  const instructions = $('p', 'Install the next marker with its tip clear of the wall. Test the angle and adjust until the tip just touches.');
  const field = $('label', 'Pen angle', 'field');
  const angle = $('input');
  angle.type = 'range';
  angle.min = 0;
  angle.max = 180;
  angle.step = 1;
  const value = $('output');
  value.setAttribute('aria-hidden', 'true');
  field.append(value, angle);
  const actions = $('div', '', 'button-row');
  const message = $('p', '', 'muted');
  message.setAttribute('role', 'status');
  let ink;
  let testedAngle;
  let busy = false;
  let resuming = false;

  function refresh() {
    angle.disabled = busy || resuming;
    test.disabled = busy || resuming;
    resume.disabled = busy || resuming || testedAngle !== angle.valueAsNumber;
    value.value = `${angle.value}°`;
  }

  async function submit(continuePrint) {
    busy = true;
    refresh();
    message.textContent = continuePrint ? 'Continuing…' : 'Testing angle…';
    try {
      const result = await printMarker(target, job, ink, angle.valueAsNumber, continuePrint);
      if (!result.accepted) throw new Error('The bot did not acknowledge the marker command.');
      resuming = continuePrint;
      if (!continuePrint) message.textContent = 'Check the marker contact before continuing.';
    } catch (error) {
      if (!signal.aborted) message.textContent = error.message;
    } finally {
      busy = false;
      if (!signal.aborted) refresh();
    }
  }

  const test = button('Test angle', () => submit(false));
  const resume = button('Confirm angle and continue', () => submit(true), 'primary');
  actions.append(test, resume);
  section.append(title, instructions, field, actions, message);
  section.hidden = true;
  angle.addEventListener('input', refresh, { signal });
  return {
    section,
    update(sample) {
      const marker = sample?.waitingForMarker && findMarker(sample.ink);
      section.hidden = !marker;
      if (!marker) return;
      if (sample.ink !== ink) {
        ink = sample.ink;
        title.textContent = `Change marker to ${marker.name}`;
        angle.value = sample.markerAngle >= 0 ? sample.markerAngle : 70;
        message.textContent = '';
        resuming = false;
      }
      testedAngle = sample.testedAngle;
      refresh();
    },
  };
}

async function showLivePrint(signal) {
  const target = botHost();
  const [savedRun, initial] = await Promise.all([
    records.lastPrint().catch(() => null), printProgress(target).catch(() => null),
  ]);
  if (signal.aborted) return;
  const activeJob = initial?.state === 'drawing' ? initial.job : undefined;
  const run = savedRun?.host === target && (!activeJob || activeJob === savedRun.job) ? savedRun : null;
  const job = activeJob || run?.job;
  const markers = new Map(run?.passes?.filter(pass => pass.commandCode).map(pass => [pass.commandCode, pass]));
  const findMarker = code => {
    const marker = markers.get(code) ?? CMYK_INKS.find(ink => ink.code === code);
    if (marker) return marker;
    const position = typeof code === 'string' && code.length === 1 ? MARKER_PASS_CODES.indexOf(code) : -1;
    if (position >= 0) return { name: `marker ${position + 1} in the print order` };
  };
  const page = $('section', '', 'live-page');
  page.append($('h1', run ? `Live print · ${run.name}` : 'Live print'));
  main.replaceChildren(page);
  if (!job) {
    page.append($('p', 'No active print.', 'muted'));
    return;
  }

  const progressRow = $('div', '', 'live-progress');
  const status = $('p', 'Waiting for print status…');
  status.setAttribute('role', 'status');
  const percent = $('progress');
  percent.max = 100;
  percent.setAttribute('aria-label', 'Drawing progress');
  const label = $('output');
  progressRow.append(percent, label);
  const viewer = $('div', '', 'live-view');
  page.append(viewer);
  const canvas = run ? livePrintCanvas(run, signal) : null;
  const controls = canvas?.controls ?? $('div', '', 'live-controls');
  let stopping = false;
  const stopStatus = $('p', '', 'muted');
  stopStatus.hidden = true;
  stopStatus.setAttribute('role', 'status');
  const stop = button('Stop print', async () => {
    stopping = true;
    stop.disabled = true;
    stopStatus.hidden = true;
    status.textContent = 'Stopping print…';
    try {
      const result = await stopPrint(target, job);
      if (!result.accepted) throw new Error('The bot did not acknowledge the stop.');
    } catch (error) {
      if (signal.aborted) return;
      stopping = false;
      stop.disabled = false;
      stopStatus.textContent = error.message;
      stopStatus.hidden = false;
    }
  }, 'danger');
  stop.hidden = true;
  controls.append(stop);
  const marker = liveMarkerControls(target, job, findMarker, signal);
  viewer.append(status, progressRow, stopStatus, controls, marker.section);
  if (canvas) {
    controls.append(liveFullscreenButton(viewer, signal));
    viewer.append(canvas.stage);
  }

  let timer;
  async function poll(firstSample) {
    let terminal = false;
    let nextCheck = 1500;
    try {
      const sample = firstSample ?? await printProgress(target);
      if (signal.aborted) return;
      if (sample.job !== job || !['drawing', 'complete', 'stopped'].includes(sample.state)) {
        terminal = true;
        canvas?.cancel();
        byId('live-nav').hidden = true;
        viewer.hidden = true;
        page.append($('p', sample.state === 'drawing' ? 'The bot is drawing a different job.' : 'No active print.', 'muted'));
        return;
      }
      const complete = sample.state === 'complete';
      const stopped = sample.state === 'stopped';
      terminal = complete || stopped;
      stop.hidden = terminal || sample.canStop !== true;
      if (terminal) {
        stopStatus.hidden = true;
        byId('live-nav').hidden = true;
      }
      const ink = findMarker(sample.ink);
      status.textContent = complete ? 'Drawing complete' : stopped ? 'Drawing stopped' :
        stopping ? 'Stopping print…' : sample.waitingForMarker ? 'Paused for marker change' :
          `Drawing${ink ? ` · ${ink.name}` : ''} · Pen ${sample.penDown ? 'down' : 'up'}`;
      marker.update(terminal || stopping ? null : sample);
      percent.value = complete ? 100 : sample.percent;
      label.value = `${Math.floor(percent.value)}%`;
      canvas?.update(sample, terminal);
    } catch {
      nextCheck = 3000;
      if (!signal.aborted) status.textContent = 'Waiting for the bot to reconnect';
    } finally {
      if (!terminal && !signal.aborted) timer = setTimeout(poll, nextCheck);
    }
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  poll(initial);
}

async function navigate() {
  const token = ++route;
  sliderEdit = null;
  pageLifetime?.abort();
  await pendingSave.catch(() => {});
  if (token !== route) return;
  pageLifetime = new AbortController();
  project = null;
  mode = 'layout';
  viewport = null;
  fitPreviewWhenReady = false;
  aligningBackground = false;
  rendered = null;
  sliderDrawing = null;
  drag = null;
  draggedLayer = null;
  revision++;
  for (const id of images.keys()) forgetImage(id);
  const [page, id] = (location.hash.slice(1) || 'projects').split('/');
  byId('projects-nav').setAttribute('aria-current', ['projects', 'project'].includes(page) ? 'page' : 'false');
  byId('walls-nav').setAttribute('aria-current', page === 'walls' ? 'page' : 'false');
  byId('colors-nav').setAttribute('aria-current', page === 'colors' ? 'page' : 'false');
  byId('bot-controls').setAttribute('aria-current', page === 'bot-controls' ? 'page' : 'false');
  byId('bot-storage').setAttribute('aria-current', page === 'storage' ? 'page' : 'false');
  byId('live-nav').setAttribute('aria-current', page === 'live' ? 'page' : 'false');
  try {
    if (page === 'project' && id) await editProject(id, token);
    else if (page === 'walls') await showWalls(token);
    else if (page === 'colors') await showColors(token);
    else if (page === 'bot-controls') showBotControls(main, pageLifetime.signal, () => records.list('walls'));
    else if (page === 'storage') showStorage(main, pageLifetime.signal);
    else if (page === 'live') await showLivePrint(pageLifetime.signal);
    else await showProjects(token);
  } catch (error) { notice(error.message); }
}
window.addEventListener('hashchange', navigate);
document.addEventListener('botstate', refreshActions);
initializeBot();
navigate();
