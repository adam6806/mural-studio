import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { artworkView, clipStrokes, compileDrawing, compileColorDrawing, drawingHome, drawingMeasures, estimateRunSeconds, frame, opening, orderStrokes, printTimeline, travelMoves, zoomView, drawingView } from '../drawing.mjs';
import { colorSeparations } from '../artwork.mjs';
import { server } from '../server.mjs';
import { keyboardControls } from '../keyboard.mjs';

test('wall edits anchor each artwork to the pin midpoint and bottom limit', () => {
  const item = { x: -100, bottom: 200, width: 150, ratio: 1.5 };
  assert.deepEqual(frame(item, { span: 1200, drop: 1000 }), { x: -100, y: 700, width: 150, height: 100 });
  assert.deepEqual(frame(item, { span: 1400, drop: 1100 }), { x: -100, y: 800, width: 150, height: 100 });
});

test('fitting rotated artwork respects the actual visible footprint', () => {
  const wall = { span: 1000, drop: 1000 };
  const item = { x: -100, bottom: 400, width: 200, ratio: 2, rotation: 90 };
  assert.deepEqual(artworkView([item], wall), drawingView([[[-50, 450], [50, 650]]], wall.span));

  // The rotated bounds overlap the opening's corner, but the image itself misses it.
  const outside = { x: 265, bottom: 800, width: 200, ratio: 10, rotation: 45 };
  assert.equal(artworkView([outside], wall), null);
});

test('a path escaping and reentering the opening becomes two pen-down strokes', () => {
  const box = { left: -100, right: 100, top: 50, bottom: 250, width: 200 };
  const visible = clipStrokes([[[-150, 100], [0, 100], [150, 100], [150, 200], [0, 200]]], box);
  assert.deepEqual(visible, [[[-100, 100], [0, 100], [100, 100]], [[100, 200], [0, 200]]]);
  const drawing = compileDrawing(visible, box);
  assert.deepEqual(drawing.strokes, visible);
  const commands = drawing.commands.split('\n');
  assert.deepEqual(commands.slice(2), [
    'p0', '0.0 50.0', 'p1', '100.0 50.0', '200.0 50.0', 'p0', '200.0 150.0', 'p1', '100.0 150.0', 'p0',
  ]);
});

test('preview distance counts clipped ink and the time estimate includes pen-up travel', () => {
  const wall = { span: 1200, drop: 750 };
  const box = opening(wall);
  const strokes = clipStrokes([[[0, 650], [0, 850]]], box);
  const drawing = compileDrawing(strokes, box);
  assert.equal(drawing.commands.split('\n')[0], 'd200.0 ');
  const measures = drawingMeasures(drawing.strokes, wall);
  assert.equal(measures.drawMm, 100);
  assert.equal(measures.travelMm, 100);
  assert.equal(measures.penTransitions, 2);
  const expectedBeltMm = 2 * (Math.hypot(600, 750) - Math.hypot(600, 650));
  assert.ok(Math.abs(measures.motorMm - expectedBeltMm) < 1e-8);
  const diameter = 10;
  const expectedMotorSeconds = expectedBeltMm * 1600 / (Math.PI * diameter * 650);
  const penSeconds = 2 * (20 / 90 + 0.2);
  assert.ok(Math.abs(estimateRunSeconds(measures, 650, diameter) - expectedMotorSeconds - penSeconds) < 1e-8);
  assert.ok(Math.abs(estimateRunSeconds(measures, 1300, diameter) - expectedMotorSeconds / 2 - penSeconds) < 1e-8);
  assert.deepEqual(drawingMeasures([], wall), { drawMm: 0, travelMm: 0, motorMm: 0, travelLegs: [], penTransitions: 0 });
});

test('the estimate respects the drawing floor and the configured pen-up speed range', () => {
  const settings = { enabled: true, speed: 20, acceleration: 10 };
  const short = { motorMm: 1, penTransitions: 0, travelLegs: [{ length: 1, motorMm: 1 }] };
  const long = { motorMm: 100, penTransitions: 0, travelLegs: [{ length: 100, motorMm: 100 }] };
  const unaccelerated = estimateRunSeconds(short, 650, 10.15);
  assert.equal(estimateRunSeconds(short, 650, 10.15, { ...settings, speed: 5 }), unaccelerated);
  assert.ok(estimateRunSeconds(long, 650, 10.15, settings) < estimateRunSeconds(long, 650, 10.15));
  const stepped = { ...settings, useMotorLimit: true, minMotorRate: 1000, maxMotorRate: 2000 };
  const floorOnly = estimateRunSeconds(long, 650, 10.15, { ...stepped, maxMotorRate: 1000 });
  assert.ok(Math.abs(floorOnly - (1600 / (Math.PI * 10.15)) * 100 / 1000) < 1e-8);
  assert.ok(estimateRunSeconds(long, 650, 10.15, stepped) < floorOnly);
});

test('stroke routing can reverse a path and avoids the old round trip', () => {
  const home = [0, 0];
  const strokes = [[[100, 20], [110, 20]], [[6, 0], [1, 0]], [[10, 50], [20, 50]]];
  const ordered = orderStrokes(strokes, home);
  assert.deepEqual(ordered[0], [[1, 0], [6, 0]]);
  assert.deepEqual(strokes[1], [[6, 0], [1, 0]]);
  const length = points => travelMoves(points, home).reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  assert.ok(length(ordered) < length(strokes));
});

test('live progress maps each coordinate command including the implicit return', () => {
  const strokes = [[[10, 5], [20, 5], [25, 7]], [[15, 60], [16, 60]]];
  const home = [30, 350];
  const { moves, finishedAt } = printTimeline(strokes, home);
  assert.deepEqual(finishedAt, [3, 5]);
  assert.deepEqual(moves.map(move => move.to), [...strokes.flat(), home]);
  assert.equal(moves[3].vertex, 0);
  assert.equal(moves[2].vertex, 2);
});

test('CMYK halftones separate the visible image and omit unused inks', () => {
  const wall = { span: 1000, drop: 700 };
  const box = opening(wall);
  function image(rgba) {
    const width = 120, rows = 90, scale = 0.2;
    const data = new Uint8ClampedArray(width * rows * 4);
    for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
    return compileColorDrawing(colorSeparations({ width, rows, scale, data }, box, 5), wall);
  }
  assert.deepEqual(image([255, 255, 255, 255]).passes, []);
  assert.deepEqual(image([0, 255, 255, 255]).passes.map(({ code }) => code), ['C']);
  assert.deepEqual(image([0, 0, 0, 255]).passes.map(({ code }) => code), ['K']);
  const red = image([200, 0, 0, 255]);
  assert.deepEqual(red.passes.map(({ code }) => code), ['Y', 'M', 'K']);
  assert.ok(red.strokes.every(stroke => stroke.every(([x, y]) =>
    x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)));
});

test('every color pass has its own trip from home and the same numbering as firmware', () => {
  const wall = { span: 1000, drop: 700 };
  const home = drawingHome(opening(wall));
  const inks = { Y: [[[10, 450], [30, 450]]], M: [], C: [[[25, 500], [40, 500]]], K: [] };
  const drawing = compileColorDrawing(inks, wall);
  const { moves, finishedAt } = printTimeline(drawing.strokes, home, drawing.passes);
  assert.deepEqual(moves.map(move => move.to), [...inks.Y[0], home, ...inks.C[0], home]);
  assert.deepEqual(moves.map(move => move.ink), ['Y', 'Y', 'Y', 'C', 'C', 'C']);
  assert.deepEqual(finishedAt, [2, 5]);
  assert.deepEqual(drawing.commands.split('\n').slice(2), [
    'cY', 'p0', '310.0 200.0', 'p1', '330.0 200.0', 'p0',
    'cC', 'p0', '325.0 250.0', 'p1', '340.0 250.0', 'p0',
  ]);
  const pathLength = moves.reduce((sum, { from, to }) => sum + Math.hypot(from[0] - to[0], from[1] - to[1]), 0);
  assert.equal(drawing.measures.drawMm, 35);
  assert.ok(Math.abs(drawing.measures.travelMm + 35 - pathLength) < 1e-6);
});

test('live zoom keeps the focus point fixed and Fit drawing frames all strokes', () => {
  const span = 1200;
  const view = { x: -600, y: 0, width: 1200, height: 800 };
  assert.deepEqual(zoomView(view, { x: 100, y: 200 }, 0.5, span), [-250, 100, 600, 400]);
  assert.equal(zoomView(view, { x: 0, y: 0 }, 0.01, span), null);
  const [x, y, width, height] = drawingView([[[-20, 220], [10, 220]], [[160, 460], [150, 500]]], span);
  assert.equal(x + width / 2, 70);
  assert.equal(y + height / 2, 360);
  assert.ok(x < -20 && x + width > 160);
  assert.ok(y < 220 && y + height > 500);
  assert.equal(drawingView([], span), null);
});

test('a dense continuous stroke exports without exceeding the browser argument limit', () => {
  const points = Array.from({ length: 150_000 }, (_, index) => [index % 2, 400]);
  const box = opening({ span: 1200, drop: 750 });
  const drawing = compileDrawing([points], box);
  assert.equal(drawing.strokes.length, 1);
  assert.equal(drawing.strokes[0].length, points.length);
  assert.equal(drawing.commands.split('\n').length, points.length + 5);
});

async function listen(t, service) {
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => service.close(resolve)));
  return `127.0.0.1:${service.address().port}`;
}

test('color jobs require supported firmware and can test, resume, and stop a parked print', async t => {
  const job = '56b9d366-511e-45c1-aff8-a1c353dec62e';
  const wall = { span: 1000, drop: 700 };
  const { commands } = compileColorDrawing({
    Y: [[[10, 450], [30, 450]]], M: [[[25, 500], [40, 500]]], C: [[[5, 400], [10, 400]]], K: [],
  }, wall);
  let controlApi = 10;
  let sample = { state: 'idle' };
  let uploaded;
  let nextInks = ['M', 'C'];
  const requests = [];
  const host = await listen(t, createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    requests.push(url.pathname);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const fields = new URLSearchParams(body.toString());
    const send = (data, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    const geometry = { phase: 'SvgSelect', safeWidth: 600, safeXFraction: 0.2, safeYFraction: 0.25, homeY: 350, topDistance: 1000, controlApi };
    if (url.pathname === '/getState' || url.pathname === '/resetSetup') return send(geometry);
    if (url.pathname === '/uploadCommands') {
      const form = await new Response(body, { headers: { 'Content-Type': request.headers['content-type'] } }).formData();
      uploaded = await form.get('commands').text();
      return send({ phase: 'RetractBelts' });
    }
    if (url.pathname === '/run') {
      sample = { state: 'drawing', job: fields.get('job'), waitingForMarker: true, ink: nextInks[0], testedAngle: -1, canStop: true };
      return send({ accepted: true });
    }
    if (url.pathname === '/printProgress') return send(sample);
    if (url.pathname === '/stopPrint') {
      assert.equal(fields.get('job'), job);
      sample = { ...sample, state: 'stopped', waitingForMarker: false };
      return send({ accepted: true }, 202);
    }
    if (url.pathname === '/printMarkerChange') {
      assert.equal(request.method, 'POST');
      const angle = Number(fields.get('angle'));
      if (!sample.waitingForMarker || fields.get('job') !== job || fields.get('ink') !== sample.ink) return send({}, 409);
      if (fields.get('action') === 'test') sample.testedAngle = angle;
      else {
        if (angle !== sample.testedAngle) return send({}, 409);
        sample = { ...sample, ink: nextInks[1], testedAngle: -1 };
      }
      return send({ accepted: true }, 202);
    }
    send({}, 404);
  }));
  const local = await listen(t, server());
  const api = (action, fields = {}) => fetch(`http://${local}/api/bot`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, action, ...fields }),
  });
  assert.equal((await api('prepare', { ...wall, commands })).status, 400);
  assert(!requests.includes('/resetSetup'));
  controlApi = 11;
  for (const invalid of [commands.replace('cM\n', 'cY\n'), commands.replace('p0\ncM', 'cM')]) {
    assert.equal((await api('prepare', { ...wall, commands: invalid })).status, 400);
  }
  assert.equal((await api('prepare', { ...wall, commands })).status, 200);
  assert.equal(uploaded, commands);
  assert.equal((await api('start', { job, speed: 650 })).status, 200);
  assert.equal((await (await api('print-progress')).json()).ink, 'M');
  const marker = { job, ink: 'M', angle: 73 };
  assert.equal((await api('print-marker', { ...marker, resume: true })).status, 400);
  assert.equal((await api('print-marker', { ...marker, resume: false })).status, 200);
  assert.equal((await (await api('print-progress')).json()).testedAngle, 73);
  assert.equal((await api('print-marker', { ...marker, resume: true })).status, 200);
  assert.equal((await api('print-marker', { ...marker, resume: true })).status, 400);
  assert.equal((await api('stop-print', { job })).status, 200);
  assert.equal((await (await api('print-progress')).json()).state, 'stopped');
  assert.equal(requests.filter(path => path === '/run').length, 1);
  assert(!requests.includes('/home'));

  const palette = commands.replace('cY\n', 'c0\n').replace('cM\n', 'c1\n').replace('cC\n', 'c2\n');
  const previousUploads = requests.filter(path => path === '/uploadCommands').length;
  assert.equal((await api('prepare', { ...wall, commands: palette })).status, 400);
  controlApi = 12;
  for (const invalid of [palette.replace('c0\n', 'c1\n'), palette.replace('c1\n', 'c0\n'),
    palette.replace('c1\n', 'cM\n'), palette.replace('c1\n', 'c01\n')]) {
    assert.equal((await api('prepare', { ...wall, commands: invalid })).status, 400);
  }
  assert.equal(requests.filter(path => path === '/uploadCommands').length, previousUploads);
  assert.equal((await api('prepare', { ...wall, commands: palette })).status, 200);
  assert.equal(uploaded, palette);
  nextInks = ['1', '2'];
  assert.equal((await api('start', { job, speed: 650 })).status, 200);
  assert.equal((await (await api('print-progress')).json()).ink, '1');
  const custom = { job, ink: '1', angle: 67 };
  assert.equal((await api('print-marker', { ...custom, ink: '2', resume: false })).status, 400);
  assert.equal((await api('print-marker', { ...custom, resume: true })).status, 400);
  assert.equal((await api('print-marker', { ...custom, resume: false })).status, 200);
  assert.equal((await (await api('print-progress')).json()).testedAngle, 67);
  assert.equal((await api('print-marker', { ...custom, resume: true })).status, 200);
  assert.equal((await (await api('print-progress')).json()).ink, '2');
  assert.equal((await api('stop-print', { job })).status, 200);
});

test('accelerated travel is passed at print start and Stop targets only the active job', async t => {
  let activeJob;
  let status = 'idle';
  let controlApi = 7;
  const requests = [];
  const host = await listen(t, createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const fields = new URLSearchParams(Buffer.concat(chunks).toString());
    requests.push([request.url, Object.fromEntries(fields)]);
    if (request.url === '/getState') response.end(JSON.stringify({ phase: 'BeginDrawing', controlApi }));
    else if (request.url === '/use45DegreePrintHome') response.end(JSON.stringify({ phase: 'PenCalibration', homeY: 387.5, controlApi }));
    else if (request.url === '/run') {
      activeJob = fields.get('job');
      status = 'drawing';
      response.end('OK');
    } else if (request.url === '/stopPrint' && fields.get('job') === activeJob) {
      status = 'stopped';
      response.writeHead(202).end(JSON.stringify({ accepted: true }));
    } else if (request.url === '/printProgress') response.end(JSON.stringify({ job: activeJob, state: status, canStop: true }));
    else response.writeHead(409).end('This drawing is no longer active');
  }));
  const local = await listen(t, server());
  const api = (action, body) => fetch(`http://${local}/api/bot`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host, action, ...body }),
  });
  const job = '56b9d366-511e-45c1-aff8-a1c353dec62e';
  const travel = { enabled: true, speed: 22, acceleration: 25 };
  assert.equal((await api('start', { job, speed: 650, travel: { ...travel, speed: 300 } })).status, 400);
  assert.equal(requests.length, 0);
  assert.equal((await api('start', { job, speed: 650, travel })).status, 200);
  assert.deepEqual(requests.at(-1), ['/run', { job, speed: '650', travelSpeed: '22', travelAcceleration: '25' }]);
  assert.equal((await (await api('print-progress')).json()).state, 'drawing');
  assert.equal((await api('stop-print', { job: '56b9d366-511e-45c1-aff8-a1c353dec62f' })).status, 400);
  assert.equal(status, 'drawing');
  assert.deepEqual(await (await api('stop-print', { job })).json(), { accepted: true });
  assert.equal((await (await api('print-progress')).json()).state, 'stopped');

  assert.equal((await api('home-45', { drop: 1550 })).status, 400);
  assert(!requests.some(([path]) => path === '/use45DegreePrintHome'));
  controlApi = 8;
  assert.equal((await (await api('home-45', { drop: 1550 })).json()).homeY, 387.5);
  assert.deepEqual(requests.at(-1), ['/use45DegreePrintHome', { drop: '1550' }]);
  assert.equal((await api('start', { job, speed: 650, travel: { ...travel, useMotorLimit: true } })).status, 200);
  assert.deepEqual(requests.at(-1), ['/run', { job, speed: '650', travelMotorRate: '2000', travelAcceleration: '25' }]);
  const bounded = { ...travel, useMotorLimit: true, minMotorRate: 1000, maxMotorRate: 2000 };
  assert.equal((await api('start', { job, speed: 650, travel: bounded })).status, 400);
  controlApi = 9;
  assert.equal((await api('start', { job, speed: 650, travel: { ...bounded, maxMotorRate: 900 } })).status, 400);
  assert.equal((await api('start', { job, speed: 650, travel: { ...bounded, minMotorRate: 600 } })).status, 400);
  assert.equal((await api('start', { job, speed: 650, travel: bounded })).status, 200);
  assert.deepEqual(requests.at(-1), ['/run', { job, speed: '650', travelMinMotorRate: '1000', travelMaxMotorRate: '2000', travelAcceleration: '25' }]);
  const testedRange = { ...bounded, maxMotorRate: 4500, acceleration: 50 };
  assert.equal((await api('start', { job, speed: 650, travel: testedRange })).status, 400);
  controlApi = 10;
  assert.equal((await api('start', { job, speed: 650, travel: { ...testedRange, maxMotorRate: 4501 } })).status, 400);
  assert.equal((await api('start', { job, speed: 650, travel: testedRange })).status, 200);
  assert.deepEqual(requests.at(-1), ['/run', { job, speed: '650', travelMinMotorRate: '1000', travelMaxMotorRate: '4500', travelAcceleration: '50' }]);
});

test('the local app uploads a complete job and coordinates print phases over HTTP', async t => {
  let phase = 'SetTopDistance';
  let distance = -1;
  let file = Buffer.alloc(0);
  let stateDelay = 0;
  let stateReads = 0;
  let job;
  const timeline = [];
  const state = () => ({ phase, topDistance: distance, safeWidth: distance * 0.6,
    safeXFraction: 0.2, safeYFraction: 0.25, homeY: 350, freeKb: 5000, moving: false });
  const mock = createServer(async (request, response) => {
    const route = new URL(request.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const content of request) chunks.push(content);
    const body = Buffer.concat(chunks);
    const fields = new URLSearchParams(body.toString());
    try {
      if (route.pathname !== '/getState') timeline.push([route.pathname, phase, fields.get('command')]);
      switch (route.pathname) {
        case '/getState':
          stateReads++;
          if (stateDelay) await new Promise(resolve => setTimeout(resolve, stateDelay));
          response.end(JSON.stringify(state()));
          return;
        case '/downloadCommands':
          if (!file.length) { response.writeHead(404).end(); return; }
          response.end(file);
          return;
        case '/setTopDistance':
          assert.equal(phase, 'SetTopDistance');
          distance = Number(fields.get('distance'));
          phase = 'SvgSelect';
          break;
        case '/uploadCommands': {
          assert.equal(phase, 'SvgSelect');
          if (route.searchParams.get('offset') === '0') file = Buffer.alloc(0);
          assert.equal(Number(route.searchParams.get('offset')), file.length);
          const boundary = request.headers['content-type'].split('boundary=')[1];
          const start = body.indexOf('\r\n\r\n') + 4;
          const end = body.indexOf(`\r\n--${boundary}`, start);
          file = Buffer.concat([file, body.subarray(start, end)]);
          if (route.searchParams.get('final') === 'true') {
            assert.equal(file.length, Number(route.searchParams.get('totalBytes')));
            phase = 'RetractBelts';
          }
          break;
        }
        case '/command': assert.match(fields.get('command'), /^(l-ret|l-0|r-ext|r-0|lower)$/); break;
        case '/doneWithPhase':
          if (phase === 'BeginDrawing') {
            phase = 'SetTopDistance';
            distance = -1;
          } else {
            assert.equal(phase, 'RetractBelts');
            phase = 'ExtendToHome';
          }
          break;
        case '/extendToHome': assert.equal(phase, 'ExtendToHome'); phase = 'PenCalibration'; break;
        case '/setServo': assert.equal(fields.get('angle'), '68'); break;
        case '/setPenDistance':
          assert.equal(phase, 'PenCalibration');
          assert.equal(fields.get('angle'), '68');
          phase = 'BeginDrawing';
          break;
        case '/run':
          assert.equal(phase, 'BeginDrawing');
          assert.equal(fields.get('speed'), '650');
          job = fields.get('job');
          phase = 'Drawing';
          break;
        case '/printProgress':
          response.end(JSON.stringify({ job, state: phase === 'Drawing' ? 'drawing' : 'complete', move: 3, fraction: 0.5 }));
          return;
        default: throw new Error('Unexpected mock route');
      }
      response.end(JSON.stringify(state()));
    } catch (error) { response.writeHead(400).end(error.message); }
  });
  const host = await listen(t, mock);
  const local = await listen(t, server());
  const connect = (action, body = {}, headers = {}) => fetch(`http://${local}/api/bot`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ host, action, ...body }),
  });
  const api = async (action, body) => {
    const response = await connect(action, body);
    const value = await response.json();
    assert.equal(response.status, 200, value.error);
    return value;
  };
  const wall = { span: 1600, drop: 1300 };
  const { commands } = compileDrawing(Array.from({ length: 1500 }, (_, index) => [[-45, 450 + index / 10], [95, 450 + index / 10]]), opening(wall));
  assert.ok(commands.length > 32768);
  const studio = await fetch(`http://${local}/`);
  assert.equal((await studio.text()).includes('Mural Studio'), true);
  assert.doesNotMatch(studio.headers.get('content-security-policy'), /'unsafe-eval'/);
  const worker = await fetch(`http://${local}/finite-curve-worker.js`);
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-security-policy'), /script-src 'self' 'unsafe-eval'/);
  assert.equal((await api('state')).phase, 'SetTopDistance');
  const bad = await connect('prepare', { ...wall, commands: commands.replace(/\d+\.\d \d+\.\d/, '9999.0 0.0') });
  assert.equal(bad.status, 400);
  assert.equal(timeline.length, 0);
  assert.deepEqual(await api('storage'), { jobBytes: null, freeBytes: 5120000, availableBytes: 5120000 });
  const stream = await connect('prepare', { ...wall, commands }, { Accept: 'application/x-ndjson' });
  assert.match(stream.headers.get('content-type'), /^application\/x-ndjson/);
  const events = (await stream.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events[0].progress.stage, 'geometry');
  assert.equal(events.find(event => event.progress?.sent > 0).progress.sent, 32768);
  assert.equal(events.at(-2).progress.sent, commands.length);
  assert.equal(events.at(-1).result.phase, 'RetractBelts');
  assert.equal(file.toString(), commands);
  const callsBeforeBlockedPrint = timeline.length;
  assert.equal((await connect('prepare', { ...wall, commands })).status, 400);
  assert.equal(timeline.length, callsBeforeBlockedPrint, 'a pending belt setup cannot be reset with the firmware’s phase advance command');
  assert.deepEqual(await api('storage'), { jobBytes: commands.length, freeBytes: 5120000 - commands.length, availableBytes: 5120000 });
  assert.equal(await api('stored-job'), commands);
  const left = { side: 'l', token: 'first', direction: 'in' };
  const right = { side: 'r', token: 'second', direction: 'out' };
  stateDelay = 1650;
  const readsBeforeStart = stateReads;
  assert.equal((await api('manual-start', left)).moving, true);
  assert.equal(stateReads, readsBeforeStart, 'motor start must not wait on a separate status request');
  assert.equal((await api('manual-hold', left)).held, true);
  stateDelay = 0;
  assert.equal((await api('manual-start', right)).moving, true);
  assert.equal((await connect('belts-ready')).status, 409);
  assert.equal((await api('manual-hold', left)).held, true);
  assert.equal((await api('manual-stop', left)).stopped, true);
  assert.equal(await api('manual-stop', right).then(result => result.stopped), true);
  assert.equal((await connect('manual-hold', right)).status, 400);
  assert.equal((await api('manual-start', { ...left, token: 'timeout' })).moving, true);
  await new Promise(resolve => setTimeout(resolve, 1550));
  assert.equal(timeline.at(-1)[2], 'l-0');
  assert.equal((await api('belts-ready')).phase, 'ExtendToHome');
  assert.equal((await api('home')).phase, 'PenCalibration');
  await api('pen-position', { command: 'lower' });
  await api('pen', { angle: 68 });
  assert.equal((await api('pen-ready', { angle: 68 })).phase, 'BeginDrawing');
  const nextJob = compileDrawing([[[0, 450], [25, 470]]], opening(wall)).commands;
  const callsBeforeNewJob = timeline.length;
  assert.equal((await api('prepare', { ...wall, commands: nextJob })).phase, 'RetractBelts');
  assert.deepEqual(timeline.slice(callsBeforeNewJob).map(([path]) => path), ['/doneWithPhase', '/setTopDistance', '/uploadCommands']);
  assert.equal(file.toString(), nextJob);
  await api('belts-ready');
  await api('home');
  await api('pen-ready', { angle: 68 });
  const run = '56b9d366-511e-45c1-aff8-a1c353dec62e';
  assert.equal((await api('start', { speed: 650, job: run })).phase, 'Drawing');
  const progress = { job: run, state: 'drawing', move: 3, fraction: 0.5 };
  const readers = await Promise.all(Array.from({ length: 4 }, () => api('print-progress')));
  assert.deepEqual(readers, Array(4).fill(progress));
  assert.equal(timeline.filter(([path]) => path === '/printProgress').length, 1);
  phase = 'SetTopDistance';
  assert.deepEqual(await api('print-progress'), progress);
  assert.equal(timeline.filter(([path]) => path === '/printProgress').length, 1);
  await new Promise(resolve => setTimeout(resolve, 1225));
  assert.equal((await api('print-progress')).state, 'complete');
  assert.equal(timeline.filter(([path]) => path === '/printProgress').length, 2);
  assert.deepEqual(timeline.filter(([path]) => path === '/command').map(item => item[2]), ['l-ret', 'r-ext', 'l-0', 'r-0', 'l-ret', 'l-0', 'lower']);
});

test('the updated bot can replace a staged job and expose storage and independent controls', async t => {
  const wall = { span: 1600, drop: 1300 };
  const commands = compileDrawing([[[0, 450], [25, 470]]], opening(wall)).commands;
  const binary = Buffer.from([0xff, 0x0a, 0x00, 0xaa]);
  const listing = { path: '/saved', totalBytes: '32000000000', freeBytes: '30999999996',
    files: [{ name: 'test.bin', directory: false, size: '4' }], more: false };
  let phase = 'RetractBelts';
  let moving = false;
  let pos;
  let jogToken;
  let beltToken;
  let angle;
  const changes = [];
  const state = () => ({ phase, moving, topDistance: wall.span, safeWidth: 960,
    safeXFraction: 0.2, safeYFraction: 0.25, homeY: 350, freeKb: 30273437, controlApi: 2 });
  const mock = createServer(async (request, response) => {
    const route = new URL(request.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const form = new URLSearchParams(body);
    const get = key => form.get(key);
    const reply = data => response.end(JSON.stringify(data));
    try {
      if (request.method === 'POST') changes.push(route.pathname);
      switch (route.pathname) {
        case '/getState': reply(state()); return;
        case '/resetSetup': assert.equal(phase, 'RetractBelts'); phase = 'SetTopDistance'; break;
        case '/setTopDistance': assert.equal(phase, 'SetTopDistance'); assert.equal(get('distance'), '1600'); phase = 'SvgSelect'; break;
        case '/uploadCommands': assert.equal(phase, 'SvgSelect'); assert.ok(body.includes(commands)); phase = 'RetractBelts'; break;
        case '/sd/files':
          assert.equal(route.searchParams.get('path'), '/saved');
          assert.equal(route.searchParams.get('offset'), '24');
          reply(listing); return;
        case '/sd/file': assert.equal(route.searchParams.get('path'), '/saved/test.bin'); response.end(binary); return;
        case '/sd/delete':
          assert.equal(get('path'), '/saved/test.bin');
          assert.equal(get('path'), get('confirm'));
          reply({ deleted: true }); return;
        case '/control/home':
          assert.equal(get('origin'), 'estimate');
          pos = { x: 480, y: 400, span: Number(get('span')), referenced: true };
          assert.equal(get('drop'), '1300');
          break;
        case '/control/state': reply(pos ?? { referenced: false }); return;
        case '/control/jog':
          if (get('action') === 'start') {
            assert.equal(get('direction'), 'right');
            assert.equal(pos.referenced, true);
            jogToken = get('token');
            pos.x += 2;
          } else {
            assert.equal(get('token'), jogToken);
            if (get('action') === 'hold') pos.x += 2;
            if (get('action') === 'stop') jogToken = undefined;
          }
          break;
        case '/control/belt':
          assert.equal(get('side'), 'l');
          if (get('action') === 'start') {
            assert.equal(get('direction'), 'in');
            beltToken = get('token');
            pos.referenced = false;
          } else {
            assert.equal(get('token'), beltToken);
            if (get('action') === 'stop') beltToken = undefined;
          }
          break;
        case '/control/servo':
          if (get('action') === 'angle') angle = Number(get('angle'));
          else if (get('action') === 'calibrate') assert.deepEqual([get('up'), get('down')], ['92', '63']);
          else if (get('action') === 'toggle') angle = 63;
          break;
        default: throw new Error(`Unexpected mock route ${route.pathname}`);
      }
      reply(state());
    } catch (error) { response.writeHead(400).end(error.message); }
  });
  const host = await listen(t, mock);
  const local = await listen(t, server());
  const connect = (action, data) => fetch(`http://${local}/api/bot`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host, action, ...data }) });
  const api = async (action, data) => {
    const reply = await connect(action, data);
    const result = await reply.json();
    assert.equal(reply.status, 200, result.error);
    return result;
  };
  moving = true;
  assert.equal((await connect('prepare', { ...wall, commands })).status, 400);
  assert.deepEqual(changes, []);
  moving = false;
  assert.equal((await api('prepare', { ...wall, commands })).phase, 'RetractBelts');
  assert.deepEqual(changes, ['/resetSetup', '/setTopDistance', '/uploadCommands']);
  assert.deepEqual(await api('storage', { path: '/saved', offset: 24 }), listing);
  const download = await connect('storage-download', { path: '/saved/test.bin' });
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), binary);
  const beforeDelete = changes.length;
  assert.equal((await connect('storage-delete', { path: '/saved/test.bin' })).status, 400);
  assert.equal((await connect('storage-delete', { path: '/saved/../test.bin', confirm: '/saved/../test.bin' })).status, 400);
  assert.equal(changes.length, beforeDelete);
  assert.deepEqual(await api('storage-delete', { path: '/saved/test.bin', confirm: '/saved/test.bin' }), { deleted: true });
  await api('manual-home', { ...wall, origin: 'estimate' });
  await api('jog-start', { token: 'test-jog', direction: 'right' });
  await api('jog-hold', { token: 'test-jog' });
  await api('jog-stop', { token: 'test-jog' });
  assert.deepEqual(await api('manual-state'), { x: 484, y: 400, span: 1600, referenced: true });
  assert.equal(jogToken, undefined);
  const belt = { side: 'l', direction: 'in', token: 'test-belt' };
  assert.equal((await api('manual-start', belt)).moving, true);
  assert.equal((await api('manual-hold', belt)).held, true);
  assert.equal((await api('manual-stop', belt)).stopped, true);
  assert.equal(beltToken, undefined);
  assert.equal((await api('manual-state')).referenced, false);
  await api('pen', { angle: 92 });
  assert.equal(angle, 92);
  await api('pen-angles', { up: 92, down: 63 });
  await api('pen-toggle');
  assert.equal(angle, 63);
  assert.equal(phase, 'RetractBelts');
});

test('keyboard holds renew before the start reply, and the return button can stop or finish a return', async t => {
  const node = () => Object.assign(new EventTarget(), { classList: { toggle() {} }, setAttribute() {} });
  const pad = Object.assign(node(), { focus() {} });
  const select = Object.assign(node(), { value: 'wall', replaceChildren() {}, append() {} });
  const origin = Object.assign(node(), { dataset: { origin: 'estimate' } });
  const returnButton = node();
  const position = {};
  const section = { querySelector: name => ({ select, '[data-keyboard-pad]': pad, '[data-position-label]': position,
    '[data-return-position]': returnButton })[name],
    querySelectorAll: () => [origin] };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  globalThis.Option = class {};
  t.after(() => { delete globalThis.window; delete globalThis.document; delete globalThis.Option; });
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ready = { referenced: true, returnAvailable: true, x: 465, y: 350, span: 1550 };
  const commands = [];
  const reports = [];
  let returned = false;
  let markerUpdates = 0;
  let acknowledge;
  const started = new Promise(resolve => { acknowledge = resolve; });
  const send = async (action, data) => {
    commands.push({ action, data });
    if (action === 'jog-start') return started;
    if (action === 'jog-hold') return returned ? { ...ready, jogEnd: 'returned' } : { ...ready, x: 471 };
    return ready;
  };
  const controller = new AbortController();
  t.after(() => controller.abort());
  const enable = keyboardControls({ querySelector: () => section }, { send, getHost: () => 'mural.local',
    signal: controller.signal, report: message => reports.push(message), onPenChange: () => { markerUpdates++; },
    getWalls: async () => [{ id: 'wall', name: 'Wall', span: 1550, drop: 1000 }] });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  enable(true);
  await flush();
  origin.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(returnButton.hidden, true);
  enable(true, true);
  await flush();
  assert.equal(returnButton.hidden, false);
  assert.equal(returnButton.disabled, false);
  commands.length = 0;
  const key = (type, repeat = false) => Object.assign(new Event(type), { key: 'ArrowRight', repeat });
  pad.dispatchEvent(key('keydown'));
  pad.dispatchEvent(key('keydown', true));
  t.mock.timers.tick(400);
  await flush();
  assert.deepEqual(commands.map(command => command.action), ['jog-start', 'jog-hold']);
  assert.equal(commands[0].data.token, commands[1].data.token);
  assert.match(position.textContent, /6 mm right/);
  acknowledge();
  await flush();
  window.dispatchEvent(key('keyup'));
  await flush();
  assert.equal(commands[2].action, 'jog-stop');
  assert.equal(commands[2].data.token, commands[0].data.token);
  assert.equal(commands[3].action, 'manual-state');

  returnButton.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(returnButton.textContent, 'Stop return');
  assert.equal(commands[4].data.direction, 'return');
  t.mock.timers.tick(400);
  await flush();
  returnButton.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(commands[6].action, 'jog-stop');
  assert.equal(commands[6].data.token, commands[4].data.token);
  assert.equal(reports.at(-1), 'Return stopped.');

  returnButton.dispatchEvent(new Event('click'));
  await flush();
  returned = true;
  t.mock.timers.tick(400);
  await flush();
  assert.equal(commands[10].action, 'jog-stop');
  assert.equal(commands[10].data.token, commands[8].data.token);
  assert.equal(returnButton.textContent, 'Return to 45°');
  assert.equal(reports.at(-1), 'Back at the 45° position.');
  assert.equal(markerUpdates, 2);
});
