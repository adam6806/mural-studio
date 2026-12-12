import { createServer } from 'node:http';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { opening, TRAVEL_LIMITS, TRAVEL_CONTROL_API, PRINT_REFERENCE_CONTROL_API, TRAVEL_RATE_CONTROL_API, HIGH_TRAVEL_RATE_CONTROL_API, COLOR_CONTROL_API, CMYK_INKS, MARKER_PALETTE_CONTROL_API, MARKER_PASS_CODES } from './drawing.mjs';

const directory = new URL('./', import.meta.url);
const configuredBotAddress = (await readFile(new URL('.mural-bot-address', directory), 'utf8').catch(error => {
  if (error.code === 'ENOENT') return '';
  throw error;
})).trim();
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ...['app', 'artwork', 'drawing', 'keyboard', 'printer', 'storage'].map(name =>
    [`/${name}.mjs`, [`${name}.mjs`, 'text/javascript; charset=utf-8']]),
  ['/vendor/paper-core.min.js', ['vendor/paper-core.min.js', 'text/javascript; charset=utf-8']],
  ['/finite-curve-worker.js', ['finite-curve-worker.js', 'text/javascript; charset=utf-8']],
  ['/vendor/finitecurve/oneline.js', ['vendor/finitecurve/oneline.js', 'text/javascript; charset=utf-8']],
  ['/vendor/finitecurve/oneline.wasm', ['vendor/finitecurve/oneline.wasm', 'application/wasm']],
  ...['LICENSE', 'NOTICE.md'].map(name => [`/vendor/finitecurve/${name}`, [`vendor/finitecurve/${name}`, 'text/plain; charset=utf-8']]),
]);

const vertices = /^-?\d{1,8}\.\d -?\d{1,8}\.\d$/;
const jobIdentifier = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const loneMotorCommands = new Set(['l-ret', 'l-ext', 'r-ret', 'r-ext']);
const verifiedAddresses = new Map();

function isLocal(address) {
  const [first, second] = address.split('.').map(Number);
  return first === 10 || first === 127 || (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) || (first === 169 && second === 254);
}

async function connection(host) {
  const requested = String(host || 'mural.local').trim();
  const input = requested.toLowerCase() === 'mural.local' && configuredBotAddress ? configuredBotAddress : requested;
  if (!/^[\w.-]+(?::[1-9]\d{0,4})?$/.test(input)) throw new Error('Enter a local hostname or IP address.');
  const [name, port] = input.split(':');
  if (port && Number(port) > 65535) throw new Error('Enter a valid network port.');
  const key = input.toLowerCase();
  const cached = verifiedAddresses.get(key);
  let address = cached?.expires > Date.now() ? cached.address : null;
  if (!address) {
    let timer;
    try {
      const resolved = await Promise.race([
        lookup(name, { family: 4 }),
        new Promise((_, reject) => { timer = setTimeout(reject, 4000); }),
      ]);
      address = resolved.address;
    } catch {
      throw new Error('Could not find the bot. Try the IP address shown on its display.');
    } finally { clearTimeout(timer); }
  }
  if (!isLocal(address)) throw new Error('The bot address must be on the local network.');
  const forget = () => {
    if (verifiedAddresses.get(key)?.address === address) verifiedAddresses.delete(key);
  };
  const request = async (path, fields = null, upload = null, timeout = 4500, stream = false) => {
    const response = await fetch(`http://${address}${port ? `:${port}` : ''}${path}`, {
      method: fields === null && upload === null ? 'GET' : 'POST',
      body: upload || (fields === null ? undefined : new URLSearchParams(fields)),
      redirect: 'error', signal: AbortSignal.timeout(timeout),
    }).catch(() => {
      forget();
      throw new Error('No response from the bot. Check its Wi-Fi connection.');
    });
    if (stream && response.ok) return response.body;
    const body = await response.text();
    if (!response.ok) {
      const error = new Error(`Bot returned HTTP ${response.status}. ${body.slice(0, 180)}`);
      error.status = response.status;
      throw error;
    }
    let result;
    try { result = JSON.parse(body); } catch { result = body; }
    if (path === '/getState') {
      if (result && typeof result.phase === 'string') verifiedAddresses.set(key, { address, expires: Date.now() + 16000, controlApi: result.controlApi });
      else forget();
    }
    return result;
  };
  request.controlApi = cached?.expires > Date.now() && cached.address === address ? cached.controlApi : 0;
  return request;
}

async function state(bot) {
  const current = await bot('/getState');
  if (!current || typeof current.phase !== 'string') throw new Error('That address did not return Mural setup state.');
  return current;
}

function number(value, low, high, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new Error(`Check the ${label}.`);
  }
  return value;
}

function validateJob(text, box) {
  if (typeof text !== 'string' || text.length > 12_000_000) throw new Error('The command file is too large.');
  const [distance, height, ...commands] = text.trimEnd().split(/\r?\n/);
  const color = commands[0]?.startsWith('c');
  const palette = color && commands[0].length === 2 && MARKER_PASS_CODES.includes(commands[0][1]);
  const inkOrder = palette ? MARKER_PASS_CODES : CMYK_INKS.map(ink => ink.code).join('');
  if (!/^d\d+(\.\d+)? ?$/.test(distance) || !/^h\d+(\.\d+)? ?$/.test(height) ||
      (!color && commands[0] !== 'p0') || commands.at(-1) !== 'p0' || !commands.includes('p1')) {
    throw new Error('Generate a pen preview with printable strokes first.');
  }
  let ink = -1;
  let pen = 'start';
  let hasStroke = false;
  let inkMoves = 0;
  for (const command of commands) {
    if (color) {
      if (command.startsWith('c')) {
        const next = command.length === 2 ? inkOrder.indexOf(command[1]) : -1;
        if (next <= ink || (palette && next !== ink + 1) || (ink >= 0 && (!hasStroke || pen !== 'up'))) {
          throw new Error('The command file contains an invalid color change.');
        }
        ink = next;
        pen = 'start';
        hasStroke = false;
        continue;
      }
      if (command === 'p0' && (pen === 'start' || (pen === 'down' && inkMoves))) {
        if (pen === 'down') hasStroke = true;
        pen = 'up';
      } else if (command === 'p1' && pen === 'positioned') {
        pen = 'down';
        inkMoves = 0;
      } else if (vertices.test(command) && (pen === 'up' || pen === 'down')) {
        if (pen === 'up') pen = 'positioned';
        else inkMoves++;
      } else {
        throw new Error('The command file contains an invalid color stroke.');
      }
    }
    if (command === 'p0' || command === 'p1') continue;
    if (!vertices.test(command)) throw new Error('The command file contains an invalid move.');
    const [x, y] = command.split(' ').map(Number);
    if (x < 0 || x > box.width + 1e-6 || y < 0 || y > box.bottom - box.top + 1e-6) {
      throw new Error('A move goes beyond the saved printable opening.');
    }
  }
  if (color && !hasStroke) throw new Error('The final color pass is empty.');
  return palette ? MARKER_PALETTE_CONTROL_API : color ? COLOR_CONTROL_API : 0;
}

async function upload(bot, commands, progress) {
  const bytes = Buffer.from(commands);
  progress?.({ stage: 'upload', sent: 0, total: bytes.length });
  let result;
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    const end = Math.min(offset + 32768, bytes.length);
    const final = end === bytes.length;
    const parameters = new URLSearchParams({ offset, totalBytes: bytes.length, final });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const form = new FormData();
        form.append('commands', new Blob([bytes.subarray(offset, end)]), 'commands.txt');
        result = await bot(`/uploadCommands?${parameters}`, null, form, 15000);
        break;
      } catch (error) {
        if (final) {
          const current = await state(bot).catch(() => null);
          if (current?.phase === 'RetractBelts') {
            progress?.({ stage: 'upload', sent: bytes.length, total: bytes.length });
            return current;
          }
        }
        if (attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    }
    progress?.({ stage: 'upload', sent: end, total: bytes.length });
  }
  if (result?.phase !== 'RetractBelts') throw new Error('The bot did not confirm the upload. Check the bot before continuing.');
  return result;
}

async function startSetup(bot, { span, drop, commands }, progress) {
  number(span, 1, 100_000, 'pin spacing');
  number(drop, 1, 100_000, 'bottom marker limit');
  if (!Number.isInteger(span)) throw new Error('The bot accepts whole millimeters for pin spacing.');
  const wall = { span, drop };
  const box = opening(wall);
  if (drop < box.top + 350) throw new Error('The saved bottom marker limit is above the bot’s home position.');
  const requiredApi = validateJob(commands, box);
  progress?.({ stage: 'geometry', sent: 0, total: Buffer.byteLength(commands) });
  let current = await state(bot);
  if (current.moving) throw new Error('Wait for the bot to stop moving before sending a new drawing.');
  if (requiredApi && !(current.controlApi >= requiredApi)) throw new Error('Update the bot firmware before sending this color print.');
  if (current.controlApi >= 2) current = await bot('/resetSetup', {});
  else if (current.phase === 'BeginDrawing') current = await bot('/doneWithPhase', {});
  if (current.phase === 'SetTopDistance') current = await bot('/setTopDistance', { distance: span });
  if (current.phase !== 'SvgSelect' || current.topDistance !== span) {
    throw new Error('Restart the bot to exit its previous setup, then send the new drawing from this window.');
  }
  if (Math.abs(current.safeWidth - box.width) > 0.1 || current.safeXFraction !== 0.2 ||
      current.safeYFraction !== 0.25 || current.homeY !== 350) {
    throw new Error('The bot’s drawing geometry differs from this preview.');
  }
  return upload(bot, commands, progress);
}

async function storedCommands(bot) {
  try {
    return await bot('/downloadCommands', null, null, 15000);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

function sdPath(value = '/') {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 240 ||
      /[\\:\x00-\x1f\x7f]/.test(value) || (value !== '/' && value.slice(1).split('/').some(part => !part || /[. ]$/.test(part)))) {
    throw new Error('Choose a valid SD card path.');
  }
  return value;
}

async function storage(bot, data) {
  const current = await state(bot);
  if (current.controlApi >= 2) {
    const offset = number(data.offset ?? 0, 0, Number.MAX_SAFE_INTEGER, 'file offset');
    if (!Number.isInteger(offset)) throw new Error('Choose a whole file offset.');
    return bot(`/sd/files?${new URLSearchParams({ path: sdPath(data.path), offset })}`, null, null, 12000);
  }
  const commands = await storedCommands(bot);
  const jobBytes = commands === null ? null : Buffer.byteLength(commands);
  const availableBytes = Number.isFinite(current.freeKb) ? current.freeKb * 1024 : null;
  return { jobBytes, availableBytes, freeBytes: availableBytes === null ? null : Math.max(0, availableBytes - (jobBytes ?? 0)) };
}

async function moveBelt(bot, command) {
  if (!loneMotorCommands.has(command)) throw new Error('Choose a supported belt movement.');
  try {
    await bot('/command', { command }, null, 1100);
    await new Promise(resolve => setTimeout(resolve, 280));
  } finally {
    await stopBelt(bot, command[0]);
  }
  return { stopped: true };
}

async function stopBelt(bot, side, token = '') {
  if (bot.controlApi >= 2) return bot('/control/belt', { action: 'stop', side, token });
  const fields = { command: `${side}-0` };
  try { await bot('/command', fields, null, 1500); }
  catch { await bot('/command', fields, null, 1500); }
}

function manualControls() {
  const motors = new Map();
  const timeout = 1400;

  function stop(move) {
    if (!move.stopping) {
      clearTimeout(move.timer);
      move.stopping = move.starting.catch(() => {}).then(async () => {
        if (move.sent) await stopBelt(move.bot, move.side, move.token);
      }).finally(() => motors.delete(move.side));
    }
    return move.stopping;
  }

  function renew(move) {
    clearTimeout(move.timer);
    move.timer = setTimeout(() => {
      stop(move).catch(() => console.warn('Could not confirm that the manual motor stopped.'));
    }, timeout);
  }

  async function control(data, activeWrite) {
    const { action, side, host, token, direction } = data;
    if (side !== 'l' && side !== 'r') throw new Error('Choose the left or right motor.');
    const move = motors.get(side);
    if (action === 'manual-stop') {
      if (move?.host === host && (!token || token === move.token)) await stop(move);
      else if (!token && !move) await stopBelt(await connection(host), side);
      return { stopped: !motors.has(side) };
    }
    if (action === 'manual-hold') {
      if (!move || move.token !== token || move.host !== host || move.stopping) {
        throw new Error('The motor timed out. Release the direction button and try again.');
      }
      move.lastContact = Date.now();
      if (move.sent) {
        renew(move);
        if (move.bot.controlApi >= 2) await move.bot('/control/belt', { action: 'hold', token, side }, null, 1000);
      }
      return { held: true };
    }
    if (activeWrite || move) throw new Error('Wait for the previous motor or setup command to finish.');
    if (motors.size && [...motors.values()].some(other => other.host !== host)) throw new Error('The manual controls are in use on another bot.');
    if (typeof token !== 'string' || !/^[\w-]{1,80}$/.test(token) || (direction !== 'in' && direction !== 'out')) {
      throw new Error('Choose In or Out to move a motor.');
    }
    const next = { side, host, token, sent: false, lastContact: Date.now() };
    motors.set(side, next);
    next.starting = (async () => {
      next.bot = await connection(host);
      if (next.stopping) return;
      if (Date.now() - next.lastContact >= timeout) throw new Error('The motor start timed out. Try the direction button again.');
      next.sent = true;
      renew(next);
      if (next.bot.controlApi >= 2) {
        await next.bot('/control/belt', { action: 'start', token, side, direction }, null, 1100);
      } else {
        await next.bot('/command', { command: `${side}-${direction === 'in' ? 'ret' : 'ext'}` }, null, 1100);
      }
      if (!next.stopping) renew(next);
    })();
    try { await next.starting; }
    catch (error) {
      await stop(next);
      throw error;
    }
    return { moving: next.sent && !next.stopping };
  }

  return { control, get active() { return motors.size > 0; } };
}

export function server() {
  let activeWrite = false;
  let lastProgress;
  const manual = manualControls();

  function printProgress(host) {
    const key = String(host || 'mural.local').trim().toLowerCase();
    if (lastProgress?.key === key && performance.now() < lastProgress.expires) return lastProgress.result;

    // Multiple Live Print tabs share the read in flight and its recent response.
    const read = { key, expires: Infinity };
    lastProgress = read;
    read.result = connection(host).then(bot => bot('/printProgress', null, null, 1500)).then(result => {
      read.expires = performance.now() + 1200;
      return result;
    }, error => {
      if (lastProgress === read) lastProgress = undefined;
      throw error;
    });
    return read.result;
  }

  return createServer(async (request, response) => {
    const headers = (status, type) => {
      // The bundled Emscripten engine generates its bindings at runtime in this worker.
      const engine = request.url === '/finite-curve-worker.js' ? " 'unsafe-eval'" : '';
      response.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; script-src 'self'${engine}; worker-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'` });
    };
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      headers(status, type);
      response.end(body);
    };
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(request.headers.host || '')) {
      return send(403, JSON.stringify({ error: 'Open Mural Studio on this computer.' }));
    }
    const resource = staticFiles.get(request.url);
    if (request.method === 'GET' && resource) {
      try { return send(200, await readFile(new URL(resource[0], directory)), resource[1]); }
      catch { return send(500, 'The app file could not be loaded.', 'text/plain'); }
    }
    if (request.method !== 'POST' || request.url !== '/api/bot') return send(404, '{}');
    if (request.headers['content-type'] !== 'application/json' ||
        (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) return send(403, '{}');
    let ownsWrite = false;
    try {
      const parts = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 14_000_000) { send(413, JSON.stringify({ error: 'The drawing job is too large.' })); return; }
        parts.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(parts).toString());
      if (['manual-start', 'manual-hold', 'manual-stop'].includes(data.action)) {
        return send(200, JSON.stringify(await manual.control(data, activeWrite)));
      }
      if (data.action === 'print-progress') return send(200, JSON.stringify(await printProgress(data.host)));
      const bot = await connection(data.host);
      if (data.action === 'state') return send(200, JSON.stringify(await state(bot)));
      if (data.action === 'stop-print') {
        if (typeof data.job !== 'string' || !jobIdentifier.test(data.job)) throw new Error('Select an active drawing to stop.');
        const result = await bot('/stopPrint', { job: data.job }, null, 3000);
        lastProgress = undefined;
        return send(200, JSON.stringify(result));
      }
      if (data.action === 'print-marker') {
        const validInk = typeof data.ink === 'string' && data.ink.length === 1 &&
          (MARKER_PASS_CODES.includes(data.ink) || CMYK_INKS.some(ink => ink.code === data.ink));
        if (typeof data.job !== 'string' || !jobIdentifier.test(data.job) ||
            !validInk || typeof data.resume !== 'boolean') {
          throw new Error('Select the active marker change.');
        }
        const angle = number(data.angle, 0, 180, 'pen angle');
        if (!Number.isInteger(angle)) throw new Error('Use a whole number for the pen angle.');
        const result = await bot('/printMarkerChange', {
          job: data.job, ink: data.ink, angle, action: data.resume ? 'resume' : 'test',
        }, null, 3000);
        lastProgress = undefined;
        return send(200, JSON.stringify(result));
      }
      if (data.action === 'manual-state') return send(200, JSON.stringify(await bot('/control/state')));
      if (['jog-start', 'jog-hold', 'jog-stop'].includes(data.action)) {
        if (data.action === 'jog-start' && (activeWrite || manual.active)) {
          return send(409, JSON.stringify({ error: 'Wait for the previous control to finish.' }));
        }
        return send(200, JSON.stringify(await bot('/control/jog', {
          action: data.action.slice(4), token: data.token ?? '', direction: data.direction ?? '',
        })));
      }
      if (activeWrite) return send(409, JSON.stringify({ error: 'The bot is still handling the previous command.' }));
      if (data.action === 'storage' || data.action === 'stored-job') {
        activeWrite = ownsWrite = true;
        const result = data.action === 'storage' ? await storage(bot, data) : await storedCommands(bot);
        return send(result === null ? 404 : 200, JSON.stringify(result ?? { error: 'There is no drawing job on the SD card.' }));
      }
      if (data.action === 'storage-download') {
        const stream = await bot(`/sd/file?${new URLSearchParams({ path: sdPath(data.path) })}`, null, null, 600000, true);
        headers(200, 'application/octet-stream');
        await pipeline(Readable.fromWeb(stream), response).catch(() => response.destroy());
        return;
      }
      if (manual.active && data.action !== 'pen') return send(409, JSON.stringify({ error: 'Stop the manual motors before continuing setup.' }));
      activeWrite = ownsWrite = true;
      if (data.action === 'prepare' && request.headers.accept === 'application/x-ndjson') {
        headers(200, 'application/x-ndjson; charset=utf-8');
        const event = fields => response.write(`${JSON.stringify(fields)}\n`);
        try {
          const result = await startSetup(bot, data, progress => event({ progress }));
          event({ result });
        } catch (error) {
          event({ error: error.message });
        }
        return response.end();
      }
      let result;
      switch (data.action) {
        case 'storage-delete': {
          const path = sdPath(data.path);
          if (path === '/' || data.confirm !== path) throw new Error('Confirm the file before deleting it.');
          result = await bot('/sd/delete', { path, confirm: path });
          break;
        }
        case 'manual-home': result = await bot('/control/home', {
          span: number(data.span, 1, 100000, 'pin spacing'), drop: number(data.drop, 1, 100000, 'marker limit'), origin: data.origin,
        }); break;
        case 'pen-toggle': result = await bot('/control/servo', { action: 'toggle' }); break;
        case 'pen-angles': result = await bot('/control/servo', { action: 'calibrate',
          up: number(data.up, 0, 180, 'pen-up angle'), down: number(data.down, -1, 180, 'pen-down angle'),
        }); break;
        case 'prepare': result = await startSetup(bot, data); break;
        case 'belt': result = await moveBelt(bot, data.command); break;
        case 'belts-ready': result = await bot('/doneWithPhase', {}); break;
        case 'home': result = await bot('/extendToHome', {}); break;
        case 'home-45': {
          if (bot.controlApi < PRINT_REFERENCE_CONTROL_API && !((await state(bot)).controlApi >= PRINT_REFERENCE_CONTROL_API)) {
            throw new Error('This firmware requires belt homing.');
          }
          result = await bot('/use45DegreePrintHome', { drop: number(data.drop, 1, 100000, 'marker limit') });
          break;
        }
        case 'pen': {
          const angle = number(data.angle, 0, 180, 'pen angle');
          result = bot.controlApi >= 2 ? await bot('/control/servo', { action: 'angle', angle }) : await bot('/setServo', { angle });
          break;
        }
        case 'pen-position': {
          if (data.command !== 'raise' && data.command !== 'lower') throw new Error('Choose raise or lower.');
          result = await bot('/command', { command: data.command });
          break;
        }
        case 'pen-ready': result = await bot('/setPenDistance', { angle: number(data.angle, 0, 180, 'pen angle') }); break;
        case 'start': {
          const fields = { speed: number(data.speed, 300, 2000, 'drawing speed') };
          if (typeof data.job === 'string' && jobIdentifier.test(data.job)) fields.job = data.job;
          if (data.travel?.enabled) {
            const { speed, acceleration } = TRAVEL_LIMITS;
            fields.travelAcceleration = number(data.travel.acceleration, acceleration.min, acceleration.max, 'travel acceleration');
            const useMotorLimit = data.travel.useMotorLimit === true;
            const hasRateBounds = data.travel.minMotorRate !== undefined || data.travel.maxMotorRate !== undefined;
            if (hasRateBounds) {
              fields.travelMinMotorRate = number(data.travel.minMotorRate, fields.speed, TRAVEL_LIMITS.maxMotorRate, 'minimum pen-up speed');
              fields.travelMaxMotorRate = number(data.travel.maxMotorRate, fields.travelMinMotorRate, TRAVEL_LIMITS.maxMotorRate, 'maximum pen-up speed');
              if (!Number.isInteger(fields.travelMinMotorRate) || !Number.isInteger(fields.travelMaxMotorRate)) {
                throw new Error('Use whole steps per second for pen-up speeds.');
              }
            } else if (useMotorLimit) fields.travelMotorRate = TRAVEL_LIMITS.motorRate;
            if (!useMotorLimit) fields.travelSpeed = number(data.travel.speed, speed.min, speed.max, 'top travel speed');
            let requiredApi = useMotorLimit ? PRINT_REFERENCE_CONTROL_API : TRAVEL_CONTROL_API;
            if (hasRateBounds) requiredApi = fields.travelMaxMotorRate > TRAVEL_LIMITS.motorRate ? HIGH_TRAVEL_RATE_CONTROL_API : TRAVEL_RATE_CONTROL_API;
            if (bot.controlApi < requiredApi && !((await state(bot)).controlApi >= requiredApi)) {
              if (hasRateBounds) throw new Error('Update the firmware to set minimum and maximum pen-up speeds.');
              if (useMotorLimit) throw new Error('This firmware requires a wall speed for accelerated travel.');
              throw new Error('This firmware uses drawing speed for pen-up travel.');
            }
          }
          result = await bot('/run', fields);
          lastProgress = undefined;
          break;
        }
        default: throw new Error('Unknown bot action.');
      }
      send(200, JSON.stringify(result));
    } catch (error) {
      send(400, JSON.stringify({ error: error.message }));
    } finally {
      if (ownsWrite) activeWrite = false;
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.MURAL_PORT || 4260);
  server().listen(port, '127.0.0.1', () => console.log(`Mural Studio 0.1 is running at http://127.0.0.1:${port}`));
}
