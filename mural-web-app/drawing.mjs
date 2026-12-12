const METRICS = { side: 0.2, top: 0.25, homeY: 350 };
const STEPS_PER_ROTATION = 1600;
const DEFAULT_PULLEY_DIAMETER = 10.14926;
// The print wizard defaults to 70° down, and the firmware defaults to 90° up.
const PEN_TRANSITION_SECONDS = 20 / 90 + 0.2;

export const DEFAULT_TRAVEL = { enabled: false, useMotorLimit: true, speed: 22, acceleration: 25, minMotorRate: 0, maxMotorRate: 2000 };
export const TRAVEL_LIMITS = { speed: { min: 5, max: 40 }, acceleration: { min: 5, max: 80 }, motorRate: 2000, maxMotorRate: 4500 };
export const TRAVEL_CONTROL_API = 7;
export const PRINT_REFERENCE_CONTROL_API = 8;
export const TRAVEL_RATE_CONTROL_API = 9;
export const HIGH_TRAVEL_RATE_CONTROL_API = 10;
export const COLOR_CONTROL_API = 11;
export const MARKER_PALETTE_CONTROL_API = 12;
// Kept in sync with the controller's color pass alphabet. CMYK codes are reserved.
export const MARKER_PASS_CODES = '0123456789ABDEFGHIJLNOPQRSTUVWXZabcdefghijklmnopqrstuvwxyz';
export const CMYK_INKS = [
  { code: 'Y', name: 'Yellow', angle: 0 },
  { code: 'M', name: 'Magenta', angle: 75 },
  { code: 'C', name: 'Cyan', angle: 15 },
  { code: 'K', name: 'Black', angle: 45 },
];

export function opening(wall, { side, top } = METRICS) {
  const width = wall.span * (1 - 2 * side);
  return { left: -width / 2, right: width / 2, top: wall.span * top, bottom: wall.drop, width };
}

export function frame(item, wall) {
  const height = item.width / item.ratio;
  return { x: item.x, y: wall.drop - item.bottom - height, width: item.width, height };
}

export function rotationFor(item, { x, y, width, height }) {
  const angle = Number.isFinite(item.rotation) ? item.rotation : 0;
  const radians = angle * Math.PI / 180;
  return { angle, radians, cx: x + width / 2, cy: y + height / 2, cos: Math.cos(radians), sin: Math.sin(radians) };
}

export function rotatePoint(x, y, { cx, cy, cos, sin }) {
  return [cx + cos * (x - cx) - sin * (y - cy), cy + sin * (x - cx) + cos * (y - cy)];
}

export function zoomView(view, focus, factor, span) {
  const width = view.width * factor;
  if (width < span / 12 || width > span * 32) return null;
  return [focus.x + (view.x - focus.x) * factor, focus.y + (view.y - focus.y) * factor, width, view.height * factor];
}

export function drawingView(strokes, span) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const stroke of strokes) {
    for (const [x, y] of stroke) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (!Number.isFinite(left)) return null;
  const pad = Math.max(right - left, bottom - top) * 0.08;
  const width = Math.max(span / 12, right - left + 2 * pad);
  const height = Math.max(span / 12, bottom - top + 2 * pad);
  return [(left + right - width) / 2, (top + bottom - height) / 2, width, height];
}

export function artworkView(items, wall) {
  const box = opening(wall);
  const corners = [];
  for (const item of items) {
    const placement = frame(item, wall);
    const { x, y, width, height } = placement;
    const rotation = rotationFor(item, placement);
    const points = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
    corners.push(clipFrame(rotation.angle ? points.map(([px, py]) => rotatePoint(px, py, rotation)) : points, box));
  }
  return drawingView(corners, wall.span);
}

function clipFrame(points, box) {
  for (const [axis, limit, direction] of [[0, box.left, 1], [0, box.right, -1], [1, box.top, 1], [1, box.bottom, -1]]) {
    if (!points.length) break;
    const visible = [];
    let start = points.at(-1);
    for (const end of points) {
      const startIn = direction * (start[axis] - limit) > 0;
      const endIn = direction * (end[axis] - limit) > 0;
      if (startIn !== endIn) {
        const progress = (limit - start[axis]) / (end[axis] - start[axis]);
        const intersection = start.map((coordinate, index) => coordinate + (end[index] - coordinate) * progress);
        intersection[axis] = limit;
        visible.push(intersection);
      }
      if (endIn) visible.push(end);
      start = end;
    }
    points = visible;
  }
  return points;
}

// Artwork is stored in paint order, with the front layer last.
export function moveArtwork(items, id, anchor, above) {
  const from = items.findIndex(layer => layer.id === id);
  const anchorIndex = items.findIndex(layer => layer.id === anchor);
  if (from < 0 || anchorIndex < 0 || from === anchorIndex) return false;
  const destination = anchorIndex + Number(above) - Number(from < anchorIndex);
  if (from === destination) return false;
  const [item] = items.splice(from, 1);
  items.splice(destination, 0, item);
  return true;
}

function clipSegment(a, b, box) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let start = 0, end = 1;
  for (const [direction, distance] of [
    [-dx, a[0] - box.left], [dx, box.right - a[0]],
    [-dy, a[1] - box.top], [dy, box.bottom - a[1]],
  ]) {
    if (direction === 0) {
      if (distance < 0) return null;
      continue;
    }
    const t = distance / direction;
    if (direction < 0) start = Math.max(start, t);
    else end = Math.min(end, t);
    if (start >= end) return null;
  }
  return [[a[0] + start * dx, a[1] + start * dy], [a[0] + end * dx, a[1] + end * dy]];
}

function equal(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.00001;
}

export function clipStrokes(strokes, box) {
  const result = [];
  for (const stroke of strokes) {
    let visible = null;
    for (let i = 1; i < stroke.length; i++) {
      if (equal(stroke[i - 1], stroke[i])) continue;
      const segment = clipSegment(stroke[i - 1], stroke[i], box);
      if (!segment) {
        visible = null;
        continue;
      }
      if (visible && equal(visible.at(-1), segment[0])) visible.push(segment[1]);
      else {
        visible = segment;
        result.push(visible);
      }
      if (!equal(segment[1], stroke[i])) visible = null;
    }
  }
  return result;
}

export function drawingHome(box, homeY = METRICS.homeY) {
  return [(box.left + box.right) / 2, box.top + homeY];
}

export function travelMoves(strokes, home) {
  let previous = home;
  const moves = strokes.map(stroke => {
    const move = [previous, stroke[0]];
    previous = stroke.at(-1);
    return move;
  });
  return strokes.length ? [...moves, [previous, home]] : [];
}

// Each coordinate written by compileDrawing is one numbered firmware move.
// The firmware adds the last move home after it reads the file.
export function printTimeline(strokes, home, passes) {
  const moves = [];
  const finishedAt = [];
  let previous = home;
  let ink;
  const inkAt = new Map();
  let first = 0;
  for (const pass of passes ?? []) {
    if (first) inkAt.set(first, pass.code);
    else ink = pass.code;
    first += pass.count;
  }
  strokes.forEach((stroke, index) => {
    if (inkAt.has(index)) {
      moves.push({ from: previous, to: home, stroke: index, vertex: 0, ink });
      previous = home;
      ink = inkAt.get(index);
    }
    stroke.forEach((point, vertex) => {
      moves.push({ from: previous, to: point, stroke: index, vertex, ink });
      previous = point;
    });
    finishedAt.push(moves.length);
  });
  moves.push({ from: previous, to: home, stroke: strokes.length, vertex: 0, ink });
  return { moves, finishedAt };
}

// Search both ends of the remaining strokes. The tree skips branches as their
// endpoints are used, so a large outline needn't rescan every remaining stroke.
export function orderStrokes(strokes, home) {
  if (strokes.length < 2) return strokes;
  const ends = strokes.map(stroke => {
    const front = { point: stroke[0], stroke, reverse: false };
    const back = { point: stroke.at(-1), stroke, reverse: true };
    front.other = back;
    back.other = front;
    return [front, back];
  }).flat();

  function build(points, axis, parent) {
    if (!points.length) return null;
    points.sort((a, b) => a.point[axis] - b.point[axis]);
    const middle = Math.floor(points.length / 2);
    const node = points[middle];
    Object.assign(node, { axis, parent, remaining: points.length,
      left: build(points.slice(0, middle), 1 - axis, node),
      right: build(points.slice(middle + 1), 1 - axis, node) });
    return node;
  }

  const root = build(ends, 0, null);
  const ordered = [];
  let current = home;
  for (const _ of strokes) {
    let nearest;
    let best = Infinity;
    function search(node) {
      if (!node?.remaining) return;
      const dx = current[0] - node.point[0], dy = current[1] - node.point[1];
      const distance = dx * dx + dy * dy;
      if (!node.used && distance < best) { nearest = node; best = distance; }
      const offset = node.axis === 0 ? dx : dy;
      const [near, far] = offset < 0 ? [node.left, node.right] : [node.right, node.left];
      search(near);
      if (offset * offset < best) search(far);
    }
    search(root);
    for (const end of [nearest, nearest.other]) {
      end.used = true;
      for (let node = end; node; node = node.parent) node.remaining--;
    }
    ordered.push(nearest.reverse ? nearest.stroke.toReversed() : nearest.stroke);
    current = ordered.at(-1).at(-1);
  }

  const distance = route => travelMoves(route, home).reduce((total, [a, b]) =>
    total + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  return distance(ordered) < distance(strokes) ? ordered : strokes;
}

export function compileDrawing(strokes, box, homeY = METRICS.homeY) {
  let last = [box.width / 2, homeY];
  let distance = 0;
  const lines = ['p0'];
  const plotted = [];
  const quantize = (coordinate, max) => Math.max(0, Math.min(Math.round(coordinate * 10), Math.floor(max * 10 + 1e-8))) / 10;
  for (const stroke of strokes) {
    const points = [];
    for (const [x, y] of stroke) {
      const current = [quantize(x - box.left, box.width), quantize(y - box.top, box.bottom - box.top)];
      if (!points.length || !equal(points.at(-1), current)) points.push(current);
    }
    if (points.length < 2) continue;
    const serialized = [];
    for (const point of points) {
      distance += Math.hypot(point[0] - last[0], point[1] - last[1]);
      last = point;
      serialized.push(point.map(value => value.toFixed(1)).join(' '));
    }
    lines.push(serialized[0], 'p1');
    for (let index = 1; index < serialized.length; index++) lines.push(serialized[index]);
    lines.push('p0');
    plotted.push(points.map(([x, y]) => [x + box.left, y + box.top]));
  }
  if (!plotted.length) return { strokes: [], commands: '' };
  distance += Math.hypot(last[0] - box.width / 2, last[1] - homeY);
  const commands = [`d${distance.toFixed(1)} `, `h${(box.bottom - box.top).toFixed(1)} `, ...lines].join('\n');
  return { strokes: plotted, commands };
}

export function compileColorDrawing(separations, wall, { inks = CMYK_INKS, previewOnly = false, markerPalette = false } = {}) {
  const box = opening(wall);
  const strokes = [];
  const passes = [];
  const bodies = [];
  const measures = { drawMm: 0, travelMm: 0, motorMm: 0, penTransitions: 0, travelLegs: [] };
  const home = drawingHome(box);
  for (const { code, name, color } of inks) {
    const clipped = clipStrokes(separations[code], box);
    const routed = orderStrokes(clipped, home);
    const pass = compileDrawing(routed, box);
    if (!pass.commands) continue;
    const commandCode = markerPalette ? MARKER_PASS_CODES[passes.length] : code;
    if (!previewOnly && !commandCode) throw new Error(`A print can use up to ${MARKER_PASS_CODES.length} markers with printable strokes.`);
    if (!previewOnly) bodies.push(`c${commandCode}\n${pass.commands.split('\n').slice(2).join('\n')}`);
    passes.push({ code, count: pass.strokes.length, ...(color ? { name, color } : {}), ...(markerPalette && !previewOnly ? { commandCode } : {}) });
    for (const stroke of pass.strokes) strokes.push(stroke);
    const stats = drawingMeasures(pass.strokes, wall);
    measures.drawMm += stats.drawMm;
    measures.travelMm += stats.travelMm;
    measures.motorMm += stats.motorMm;
    measures.penTransitions += stats.penTransitions;
    for (const leg of stats.travelLegs) measures.travelLegs.push(leg);
  }
  const distance = (measures.drawMm + measures.travelMm).toFixed(1);
  const height = (box.bottom - box.top).toFixed(1);
  const commands = bodies.length ? [`d${distance} `, `h${height} `, ...bodies].join('\n') : '';
  return { commands, strokes, passes, measures };
}

export function drawingMeasures(strokes, wall) {
  const home = drawingHome(opening(wall));
  const halfSpan = wall.span / 2;
  let [x, y] = home;
  let left = Math.hypot(halfSpan, y);
  let right = left;
  let drawMm = 0;
  let travelMm = 0;
  let motorMm = 0;
  const travelLegs = [];

  function travel([targetX, targetY], drawing) {
    const dx = targetX - x;
    const dy = targetY - y;
    const length = Math.hypot(dx, dy);
    if (drawing) drawMm += length;
    else travelMm += length;
    // Sample longer moves so a belt that changes direction still contributes to the estimate.
    const samples = Math.min(24, Math.ceil(length / 20));
    let legMotorMm = 0;
    for (let index = 1; index <= samples; index++) {
      const ratio = index / samples;
      const currentX = x + dx * ratio;
      const currentY = y + dy * ratio;
      const nextLeft = Math.hypot(halfSpan + currentX, currentY);
      const nextRight = Math.hypot(halfSpan - currentX, currentY);
      legMotorMm += Math.max(Math.abs(nextLeft - left), Math.abs(nextRight - right));
      left = nextLeft;
      right = nextRight;
    }
    motorMm += legMotorMm;
    if (!drawing && length > 0) travelLegs.push({ length, motorMm: legMotorMm });
    x = targetX;
    y = targetY;
  }

  for (const stroke of strokes) {
    travel(stroke[0], false);
    for (let index = 1; index < stroke.length; index++) travel(stroke[index], true);
  }
  travel(home, false);
  return { drawMm, travelMm, motorMm, travelLegs, penTransitions: strokes.length * 2 };
}

export function estimateRunSeconds({ motorMm, penTransitions, travelLegs = [] }, speed, diameter = DEFAULT_PULLEY_DIAMETER, travel) {
  const stepsPerMm = STEPS_PER_ROTATION / (Math.PI * diameter);
  let seconds = motorMm * stepsPerMm / speed + penTransitions * PEN_TRANSITION_SECONDS;
  if (travel?.enabled) {
    for (const leg of travelLegs) {
      const motorSteps = leg.motorMm * stepsPerMm;
      if (motorSteps <= 0) continue;
      const minRate = Math.max(speed, travel.minMotorRate || speed);
      const maxRate = Math.max(minRate, travel.maxMotorRate || TRAVEL_LIMITS.motorRate);
      const floorTime = motorSteps / minRate;
      const floorSpeed = leg.length / floorTime;
      const rampPeak = Math.sqrt(floorSpeed ** 2 + travel.acceleration * leg.length);
      const peak = travel.useMotorLimit ? rampPeak : Math.max(floorSpeed, Math.min(travel.speed, rampPeak));
      const rampTime = (peak - floorSpeed) / travel.acceleration;
      const cruiseDistance = Math.max(0, leg.length - (floorSpeed + peak) * rampTime);
      const planned = 2 * rampTime + cruiseDistance / peak;
      seconds += Math.max(motorSteps / maxRate, Math.min(planned, floorTime)) - motorSteps / speed;
    }
  }
  return seconds;
}

export function pathPreview(strokes) {
  return strokes.map(stroke => stroke.map(([x, y], index) =>
    `${index ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('')).join('');
}
