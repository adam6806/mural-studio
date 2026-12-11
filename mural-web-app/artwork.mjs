import { frame, clipStrokes, opening, compileDrawing, drawingMeasures, drawingHome, orderStrokes, CMYK_INKS, compileColorDrawing } from './drawing.mjs';

const infill = { key: 'infill', label: 'Infill density', min: 0, max: 4, value: 0 };
const amplitude = { key: 'amplitude', label: 'Amplitude', min: 0, max: 10, step: 0.5, value: 0, unit: ' mm', zero: 'Auto' };
const scanAngle = { key: 'angle', label: 'Angle', min: -90, max: 90, step: 5, value: 0, unit: '°' };
export const generationSettings = {
  path: [infill, { key: 'flatten', label: 'Flatten overlapping filled shapes', value: false }],
  outline: [infill, { key: 'despeckle', label: 'Despeckle', min: 0, max: 200, value: 0 }],
  zigzag: [
    amplitude,
    scanAngle,
    { key: 'brightness', label: 'Brightness', min: -100, max: 100, step: 5, value: 0 },
    { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 5, value: 0 },
    { key: 'blackPoint', label: 'Black point', min: 0, max: 90, step: 5, value: 0, unit: '%' },
    { key: 'whitePoint', label: 'White point', min: 10, max: 100, step: 5, value: 100, unit: '%' },
    { key: 'gamma', label: 'Gamma', min: 0.3, max: 3, step: 0.1, value: 1 },
    { key: 'liftOnTransparent', label: 'Lift on transparent areas', value: false },
    { key: 'linkRows', label: 'Link nearby rows with pen down', value: false },
  ],
  'cmyk-zigzag': [amplitude, { ...scanAngle, label: 'Angle offset' }],
  finite: [
    { key: 'resolution', label: 'Resolution', min: 30, max: 100, value: 45 },
    { key: 'contrast', label: 'Contrast', min: 0, max: 100, value: 50 },
    { key: 'whiteCutoff', label: 'White cutoff', min: 0, max: 255, value: 240 },
    { key: 'invert', label: 'Invert', value: false },
  ],
};

export function generationOptions(project) {
  const saved = project.generation?.[project.mode];
  return Object.fromEntries((generationSettings[project.mode] ?? []).map(({ key, value, min, max }) => {
    const candidate = saved?.[key];
    if (typeof value === 'boolean') return [key, typeof candidate === 'boolean' ? candidate : value];
    return [key, Number.isFinite(candidate) ? Math.max(min, Math.min(max, candidate)) : value];
  }));
}

const tags = new Set('svg g defs symbol use path line polygon polyline rect circle ellipse text tspan title desc clipPath mask pattern linearGradient radialGradient stop style'.split(' '));
const namespace = 'http://www.w3.org/2000/svg';

export function cleanSvg(source) {
  if (source.length > 4_000_000) throw new Error('Choose an SVG smaller than 4 MB.');
  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = document.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== namespace || document.querySelector('parsererror')) {
    throw new Error('This file is not a valid SVG.');
  }
  const safeCss = value => !/[\\@]/.test(value) && [...value.matchAll(/url\s*\(([^)]*)\)/gi)]
    .every(match => /^['"]?#[\w.:-]+['"]?$/.test(match[1].trim()));
  for (const element of [root, ...root.querySelectorAll('*')]) {
    if (element.namespaceURI !== namespace || !tags.has(element.localName) ||
        (element.localName === 'style' && !safeCss(element.textContent))) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      const localName = attribute.localName.toLowerCase();
      if (localName.startsWith('on') || localName === 'base' ||
          (localName === 'href' && !/^#[\w.:-]+$/.test(attribute.value)) ||
          (!safeCss(attribute.value) && (localName === 'style' || /url\s*\(/i.test(attribute.value)))) {
        element.removeAttributeNode(attribute);
      }
    }
  }
  const viewBox = root.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number);
  const size = value => /^\d+(\.\d+)?(px)?$/.test(value || '') ? parseFloat(value) : NaN;
  const width = size(root.getAttribute('width')) || viewBox?.[2] || 300;
  const height = size(root.getAttribute('height')) || viewBox?.[3] || 150;
  if (![width, height].every(value => Number.isFinite(value) && value > 0) || width / height > 1000 || height / width > 1000) {
    throw new Error('The SVG has unsupported dimensions.');
  }
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  if (!viewBox) root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  if (viewBox && (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0)) {
    throw new Error('The SVG has an invalid viewBox.');
  }
  return { svg: new XMLSerializer().serializeToString(root), ratio: width / height, sourceWidth: width };
}

export function artworkUrl(artwork) {
  return URL.createObjectURL(artwork.image ?? new Blob([artwork.svg], { type: 'image/svg+xml' }));
}

async function decode(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export async function readArtworkFile(file) {
  if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') {
    if (file.size > 4_000_000) throw new Error('Choose an SVG smaller than 4 MB.');
    return cleanSvg(await file.text());
  }
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!png && !jpeg) throw new Error('Choose a JPEG, PNG, or SVG file.');
  const source = file.slice(0, file.size, png ? 'image/png' : 'image/jpeg');
  const url = artworkUrl({ image: source });
  try {
    const { naturalWidth, naturalHeight } = await decode(url);
    if (!naturalWidth || !naturalHeight) throw new Error('The image has no dimensions.');
    return { image: source, ratio: naturalWidth / naturalHeight };
  } catch {
    throw new Error(`The ${png ? 'PNG' : 'JPEG'} could not be opened.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

let scope;

function paperScope() {
  if (!scope) {
    scope = new globalThis.paper.PaperScope();
    scope.setup(new scope.Size(1, 1));
  }
  return scope;
}

function directPaths(project, options) {
  const scope = paperScope();
  const strokes = [];
  const shapes = [];
  let unsupported = false;
  let points = 0;
  for (const artwork of project.items) {
    const placement = frame(artwork, project.wall);
    const imported = scope.project.importSVG(artwork.svg, { insert: false, expandShapes: true });
    const scale = placement.width / artwork.sourceWidth;
    const collect = (item, parents, paint, shape) => {
      if (!item.visible || item.opacity === 0 || item.clipMask) return;
      const chain = [item, ...parents];
      const visiblePaint = item.strokeColor || item.fillColor ? item : paint;
      if (item.clipped) unsupported = true;
      if (item.children) {
        const group = item instanceof scope.CompoundPath
          ? { paths: [], color: visiblePaint?.fillColor, evenOdd: item.fillRule === 'evenodd', opaque: chain.every(entry => entry.opacity === 1) }
          : undefined;
        if (group) shapes.push(group);
        for (const child of item.children) collect(child, chain, visiblePaint, group);
        return;
      }
      if (!(item instanceof scope.Path)) { unsupported = true; return; }
      if (item.length === 0 || !visiblePaint) return;
      const map = point => {
        for (const child of chain) point = child.matrix.transform(point);
        return [placement.x + point.x * scale, placement.y + point.y * scale];
      };
      const copy = item.clone({ insert: false });
      const origin = map(new scope.Point(0, 0));
      const xUnit = map(new scope.Point(1, 0));
      const yUnit = map(new scope.Point(0, 1));
      const mmPerUnit = Math.max(Math.hypot(xUnit[0] - origin[0], xUnit[1] - origin[1]),
        Math.hypot(yUnit[0] - origin[0], yUnit[1] - origin[1]), 0.00001);
      copy.flatten(0.2 / mmPerUnit);
      const stroke = copy.segments.map(segment => map(segment.point));
      if (copy.closed) stroke.push(stroke[0]);
      points += stroke.length;
      if (points > 250_000) throw new Error('This SVG is too detailed for path tracing. Simplify it or try Outline trace.');
      strokes.push(stroke);
      if (shape) shape.paths.push(stroke);
      else shapes.push({ paths: [stroke], color: visiblePaint.fillColor, evenOdd: visiblePaint.fillRule === 'evenodd',
        opaque: chain.every(entry => entry.opacity === 1) });
    };
    try { collect(imported, [], null); } finally { imported.remove(); }
  }
  if (!options.flatten && !options.infill) return { strokes, unsupported };
  if (options.flatten) flattenShapes(shapes, scope);
  const paths = shapes.flatMap(shape => {
    const color = shape.color;
    const filled = color && color.alpha > 0 && color.toCSS(true) !== '#ffffff';
    return options.infill && filled ? [...shape.paths, ...crosshatch(shape.paths, options.infill, shape.evenOdd, opening(project.wall))] : shape.paths;
  });
  return { strokes: paths, unsupported };
}

function isClosed(points) {
  return points.length > 3 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1];
}

function polygonArea(points) {
  let area = 0;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1], [nx, ny] = points[i];
    area += x * ny - nx * y;
  }
  return Math.abs(area / 2);
}

function flattenShapes(shapes, scope) {
  const occluders = [];
  for (const shape of shapes.toReversed()) {
    if (!shape.color?.alpha || !shape.paths.length || !shape.paths.every(isClosed)) continue;
    const children = shape.paths.map(points => new scope.Path({ segments: points.slice(0, -1), closed: true, insert: false }));
    const original = children.length === 1 ? children[0] : new scope.CompoundPath({ children, insert: false });
    original.fillRule = shape.evenOdd ? 'evenodd' : 'nonzero';
    let visible = original;
    for (const cover of occluders) {
      if (!visible.bounds.intersects(cover.bounds)) continue;
      visible = visible.subtract(cover, { insert: false });
    }
    if (visible !== original) {
      shape.paths = (visible.children ?? [visible]).flatMap(path => {
        if (!path.segments.length) return [];
        path.flatten(0.2);
        const points = path.segments.map(({ point }) => [point.x, point.y]);
        return [[...points, points[0]]];
      });
    }
    if (shape.opaque && shape.color.alpha === 1) occluders.push(original);
  }
}

function crosshatch(paths, density, evenOdd, box) {
  const spacing = [0, 20, 15, 10, 7][Math.round(density)];
  const strokes = [];
  if (!spacing) return strokes;
  for (const direction of [-1, 1]) {
    const rows = new Map();
    const min = Math.floor((box.top - box.right) / (spacing * Math.SQRT2));
    const max = Math.ceil((box.bottom + box.right) / (spacing * Math.SQRT2));
    for (const path of paths) {
      if (!isClosed(path)) continue;
      for (let i = 1; i < path.length; i++) {
        const [x, y] = path[i - 1], [nx, ny] = path[i];
        const start = (y - direction * x) / (spacing * Math.SQRT2);
        const end = (ny - direction * nx) / (spacing * Math.SQRT2);
        const first = Math.max(min, Math.ceil(Math.min(start, end)));
        const last = Math.min(max, Math.ceil(Math.max(start, end)) - 1);
        for (let row = first; row <= last; row++) {
          const crossing = [x + (nx - x) * (row - start) / (end - start), Math.sign(end - start)];
          if (!rows.has(row)) rows.set(row, []);
          rows.get(row).push(crossing);
        }
      }
    }
    for (const [row, crossings] of rows) {
      const intercept = row * spacing * Math.SQRT2;
      let winding = 0, entry;
      for (const [x, sign] of crossings.sort((a, b) => a[0] - b[0])) {
        const wasInside = evenOdd ? Boolean(winding % 2) : winding !== 0;
        winding += sign;
        const inside = evenOdd ? Boolean(winding % 2) : winding !== 0;
        if (!wasInside && inside) entry = x;
        if (wasInside && !inside && (x - entry) * Math.SQRT2 >= spacing) {
          strokes.push([[entry, intercept + direction * entry], [x, intercept + direction * x]]);
        }
      }
    }
  }
  return strokes;
}

async function raster(project, box, transparency) {
  const canvas = document.createElement('canvas');
  const height = box.bottom - box.top;
  const scale = Math.min(1.4, 1800 / Math.max(box.width, height));
  canvas.width = Math.max(1, Math.ceil(box.width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!transparency) {
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  for (const artwork of project.items) {
    const placement = frame(artwork, project.wall);
    const url = artworkUrl(artwork);
    try {
      const image = await decode(url);
      context.drawImage(image, (placement.x - box.left) * scale, (placement.y - box.top) * scale,
        placement.width * scale, placement.height * scale);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const { width, height: rows } = canvas;
  const { data } = context.getImageData(0, 0, width, rows);
  const dark = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= rows) return 0;
    const i = (y * width + x) * 4;
    const shade = 1 - (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) / 255;
    return transparency ? shade * data[i + 3] / 255 : shade;
  };
  const alpha = (x, y) => data[(y * width + x) * 4 + 3];
  return { width, rows, scale, dark, alpha, canvas, data };
}

const bayer = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function inkSampler({ width, rows, scale, data }, box, code) {
  const channel = code === 'C' ? 0 : code === 'M' ? 1 : 2;
  return (x, y) => {
    const px = Math.floor((x - box.left) * scale);
    const py = Math.floor((y - box.top) * scale);
    if (px < 0 || px >= width || py < 0 || py >= rows) return 0;
    const i = 4 * (py * width + px);
    const white = Math.max(data[i], data[i + 1], data[i + 2]);
    if (code === 'K') return 1 - white / 255;
    return white ? 1 - data[i + channel] / white : 0;
  };
}

export function colorSeparations(pixels, box, spacing) {
  const pitch = Math.max(1, Math.min(20, Number(spacing) || 4));
  const height = box.bottom - box.top;
  const radius = Math.hypot(box.width, height) / 2;
  const cells = Math.ceil(radius / pitch);
  const centerX = (box.left + box.right) / 2;
  const centerY = (box.top + box.bottom) / 2;
  return Object.fromEntries(CMYK_INKS.map(({ code, angle }) => {
    const cosine = Math.cos(angle * Math.PI / 180);
    const sine = Math.sin(angle * Math.PI / 180);
    const strokes = [];
    const point = (u, v) => [centerX + u * cosine - v * sine, centerY + u * sine + v * cosine];
    const coverage = inkSampler(pixels, box, code);

    let reverse = false;
    for (let row = -cells; row <= cells; row++) {
      const v = row * pitch;
      const line = [];
      let start;
      for (let column = -cells; column <= cells + 1; column++) {
        const u = column * pitch;
        const [x, y] = point(u, v);
        // Share the threshold across neighboring samples so flat regions draw
        // longer marks without losing the image edges sampled at every cell.
        const screenColumn = (Math.floor(column / 3) + (row >> 2)) & 3;
        const marked = column <= cells && coverage(x, y) > (bayer[(row & 3) * 4 + screenColumn] + 0.5) / 16;
        if (marked && start === undefined) start = u - pitch / 2;
        if (!marked && start !== undefined) {
          line.push([point(start, v), point(u - pitch / 2, v)]);
          start = undefined;
        }
      }
      if (!line.length) continue;
      orientRow(line, reverse);
      reverse = !reverse;
      for (const stroke of line) strokes.push(stroke);
    }
    return [code, strokes];
  }));
}

const zigzagAngles = { Y: 0, M: 36, C: -31, K: 67 };
const zigzagThresholds = [0.09, 0.31, 0.19, 0.43];

function inkBounds({ width, rows, scale, data }, box) {
  let left = width;
  let right = -1;
  let top = rows;
  let bottom = -1;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // With the lowest row threshold, samples this close to white cannot draw ink.
      if (Math.min(data[i], data[i + 1], data[i + 2]) >= 235) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < left) return [];
  return [[left, top], [right + 1, top], [right + 1, bottom + 1], [left, bottom + 1]]
    .map(([x, y]) => [box.left + x / scale, box.top + y / scale]);
}

function simplifyZigzag(points) {
  // The command file rounds to tenths of a millimeter.
  const toleranceSquared = 0.08 ** 2;
  const simplified = [points[0]];
  const segments = [[0, points.length - 1]];
  while (segments.length) {
    const [first, last] = segments.pop();
    const [x, y] = points[first];
    const dx = points[last][0] - x;
    const dy = points[last][1] - y;
    const lengthSquared = dx * dx + dy * dy;
    let best = toleranceSquared;
    let split = -1;
    for (let i = first + 1; i < last; i++) {
      const px = points[i][0] - x;
      const py = points[i][1] - y;
      const fraction = Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared));
      const error = (px - fraction * dx) ** 2 + (py - fraction * dy) ** 2;
      if (error > best) {
        best = error;
        split = i;
      }
    }
    if (split === -1) simplified.push(points[last]);
    else segments.push([split, last], [first, split]);
  }
  return simplified;
}

export function colorZigzagSeparations(pixels, box, spacing, { amplitude = 0, angle = 0 } = {}) {
  const pitch = Math.max(1, Math.min(20, Number(spacing) || 4));
  const step = pitch * 1.53 / 8;
  const maxAmplitude = amplitude || pitch * 0.4;
  const centerX = (box.left + box.right) / 2;
  const centerY = (box.top + box.bottom) / 2;
  const bounds = inkBounds(pixels, box);
  let vertices = 0;
  return Object.fromEntries(CMYK_INKS.map(({ code }) => {
    const strokes = [];
    if (!bounds.length) return [code, strokes];
    const rotation = (zigzagAngles[code] + angle) * Math.PI / 180;
    const cosine = Math.cos(rotation), sine = Math.sin(rotation);
    const corners = bounds.map(([x, y]) => [
      (x - centerX) * cosine + (y - centerY) * sine,
      -(x - centerX) * sine + (y - centerY) * cosine,
    ]);
    const startTick = Math.floor(Math.min(...corners.map(([u]) => u)) / step);
    const endTick = Math.ceil(Math.max(...corners.map(([u]) => u)) / step);
    const startRow = Math.floor(Math.min(...corners.map(([, v]) => v)) / pitch);
    const endRow = Math.ceil(Math.max(...corners.map(([, v]) => v)) / pitch);
    if ((endRow - startRow + 1) * (endTick - startTick + 1) > 10_000_000) {
      throw new Error('The color zigzag is too dense for this wall size. Increase line spacing or scale down the artwork.');
    }
    const sample = inkSampler(pixels, box, code);
    // Tone down black in midtones so it doesn't obscure the CMY layers.
    const coverage = code === 'K' ? (x, y) => sample(x, y) ** 1.65 : sample;
    let reverse = false;
    for (let row = startRow; row <= endRow; row++) {
      const v = row * pitch;
      const threshold = zigzagThresholds[row & 3];
      const rowStrokes = [];
      let path = [];
      const finish = () => {
        if (path.length >= 4) {
          const stroke = simplifyZigzag(path);
          vertices += stroke.length;
          if (vertices > 450_000) throw new Error('The color zigzag has too many moves. Increase line spacing.');
          rowStrokes.push(stroke);
        }
        path = [];
      };
      for (let tick = startTick; tick <= endTick; tick++) {
        const u = tick * step;
        const x = centerX + u * cosine - v * sine;
        const y = centerY + u * sine + v * cosine;
        const tone = coverage(x, y);
        if (tone < threshold) {
          if (path.length) finish();
          continue;
        }
        const phase = ((tick + (row & 1) * 2) & 7) / 8;
        const wave = 1 - 4 * Math.abs(phase - 0.5);
        const offset = maxAmplitude * (tone - threshold) / (1 - threshold) * wave;
        const tipX = x - sine * offset, tipY = y + cosine * offset;
        if (coverage(tipX, tipY) < threshold * 0.85) {
          if (path.length) finish();
          continue;
        }
        path.push([tipX, tipY]);
      }
      finish();
      if (!rowStrokes.length) continue;
      orientRow(rowStrokes, reverse);
      reverse = !reverse;
      for (const path of rowStrokes) strokes.push(path);
    }
    return [code, strokes];
  }));
}

function scanField({ width, rows, dark, alpha, scale }, box, options) {
  const angle = options.angle * Math.PI / 180;
  const sine = Math.sin(angle), cosine = Math.cos(angle);
  const rotatedWidth = angle ? Math.ceil(cosine * width + Math.abs(sine) * rows) : width;
  const rotatedHeight = angle ? Math.ceil(cosine * rows + Math.abs(sine) * width) : rows;
  function point(x, y) {
    if (!angle) return [x, y];
    const dx = x - rotatedWidth / 2, dy = y - rotatedHeight / 2;
    return [width / 2 + cosine * dx - sine * dy, rows / 2 + sine * dx + cosine * dy];
  }

  const contrast = (259 * (options.contrast + 255)) / (255 * (259 - options.contrast));
  const black = options.blackPoint / 100, white = Math.max(black + 0.01, options.whitePoint / 100);
  function shade(x, y) {
    let [px, py] = point(x, y);
    px = Math.floor(px);
    py = Math.floor(py);
    if (px < 0 || py < 0 || px >= width || py >= rows || (options.liftOnTransparent && !alpha(px, py))) return 0;
    const luma = ((1 - dark(px, py) + options.brightness * 0.005 - 0.5) * contrast + 0.5 - black) / (white - black);
    return Math.pow(1 - Math.max(0, Math.min(1, luma)), options.gamma);
  }
  function wallPoint(x, y, offset = 0) {
    const [px, py] = point(x, y);
    return [box.left + px / scale - sine * offset, box.top + py / scale + cosine * offset];
  }
  return { width: rotatedWidth, height: rotatedHeight, shade, wallPoint };
}

function orientRow(row, reverse) {
  if (reverse) {
    row.reverse();
    for (const path of row) path.reverse();
  }
}

function zigzag(pixels, box, spacing, options) {
  const strokes = [];
  const { scale } = pixels;
  const { width, height, shade, wallPoint } = scanField(pixels, box, options);
  const gap = Math.max(2, Math.round(spacing * scale));
  const step = Math.max(1, Math.round(gap / 2));
  let reverseRow = false;
  let previousRowY = -Infinity;
  for (let y = gap / 2; y < height; y += gap) {
    const row = [];
    let stroke = [];
    let sign = 1;
    for (let x = 0; x <= width; x += step) {
      const darkness = shade(x, y);
      if (darkness > 0.045) {
        const amplitude = options.amplitude ? darkness * options.amplitude : darkness * spacing * 0.46;
        stroke.push(wallPoint(x, y, sign * amplitude));
        sign *= -1;
      } else if (stroke.length) {
        if (stroke.length === 1) stroke.push(wallPoint(x - step / 2, y));
        row.push(stroke);
        stroke = [];
      }
    }
    if (stroke.length > 1) row.push(stroke);
    if (!row.length) continue;
    orientRow(row, reverseRow);
    if (options.linkRows && y - previousRowY === gap) {
      const [x1, y1] = strokes.at(-1).at(-1);
      const [x2, y2] = row[0][0];
      if (Math.hypot(x2 - x1, y2 - y1) <= 2 * spacing) strokes.at(-1).push(...row.shift());
    }
    strokes.push(...row);
    reverseRow = !reverseRow;
    previousRowY = y;
    if (strokes.length > 35_000) throw new Error('This drawing generates too many short strokes. Try wider line spacing.');
  }
  return strokes;
}

function hatch({ width, rows, dark, scale }, box, spacing) {
  const strokes = [];
  const gap = Math.max(2, Math.round(spacing * scale));
  let reverse = false;
  for (let row = Math.floor(gap / 2); row < rows; row += gap) {
    const rowStrokes = [];
    const y = box.top + row / scale;
    let line;
    for (let x = 0; x < width; x += gap) {
      const right = Math.min(width, x + gap);
      let runStart = x;
      let darkness = 0;
      for (let sample = x; sample <= right; sample++) {
        const shade = sample < right ? dark(sample, row) : 0;
        if (shade > 0.045) { darkness += shade; continue; }
        if (sample > runStart) {
          const length = sample - runStart;
          const margin = darkness / length > 0.985 ? 0 : (length - darkness) / 2;
          const start = box.left + (runStart + margin) / scale;
          const end = box.left + (sample - margin) / scale;
          if (line && Math.abs(line[1][0] - start) < 0.00001) line[1][0] = end;
          else {
            line = [[start, y], [end, y]];
            rowStrokes.push(line);
          }
        }
        runStart = sample + 1;
        darkness = 0;
      }
    }
    if (rowStrokes.length) {
      orientRow(rowStrokes, reverse);
      strokes.push(...rowStrokes);
      reverse = !reverse;
    }
    if (strokes.length > 35_000) throw new Error('This drawing generates too many short strokes. Try wider line spacing.');
  }
  return strokes;
}

function outlines({ width, rows, dark, scale }, box, despeckle) {
  const edges = new Map();
  const stride = width + 1;
  const add = (x, y, nx, ny) => {
    const from = y * stride + x;
    const to = ny * stride + nx;
    if (!edges.has(from)) edges.set(from, []);
    edges.get(from).push(to);
  };
  const ink = (x, y) => dark(x, y) > 0.25;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      if (!ink(x, y)) continue;
      if (!ink(x, y - 1)) add(x, y, x + 1, y);
      if (!ink(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!ink(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!ink(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  if (edges.size > 250_000) throw new Error('The artwork has too many edges for Outline trace.');
  const strokes = [];
  while (edges.size) {
    let point = edges.keys().next().value;
    const stroke = [];
    do {
      stroke.push([box.left + (point % stride) / scale, box.top + Math.floor(point / stride) / scale]);
      const next = edges.get(point);
      if (!next) break;
      const target = next.pop();
      if (!next.length) edges.delete(point);
      point = target;
    } while (true);
    if (stroke.length > 2 && (!despeckle || polygonArea(stroke) * scale * scale >= despeckle)) strokes.push(stroke);
  }
  return strokes;
}

async function finiteCurve(canvas, box, options) {
  if (options.invert) {
    // Invert painted artwork before compositing it onto white. Inverting the
    // flattened wall in the engine would turn all unpainted space into ink.
    const context = canvas.getContext('2d');
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let index = 0; index < image.data.length; index += 4) {
      const opacity = image.data[index + 3] / 255;
      for (let channel = 0; channel < 3; channel++) {
        image.data[index + channel] = 255 - opacity * image.data[index + channel];
      }
      image.data[index + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not prepare the artwork for Finitecurve.');
  const png = await blob.arrayBuffer();
  const worker = new Worker('/finite-curve-worker.js');
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = () => reject(new Error('The Finitecurve engine could not load.'));
      worker.postMessage({ png, options: { ...options, invert: false } }, [png]);
    });
  } finally {
    worker.terminate();
  }
  const data = result.svg.match(/<path\b[^>]*\sd=(["'])(.*?)\1/s)?.[2];
  if (!data || !result.width || !result.height) return [];
  const scope = paperScope();
  const xScale = box.width / result.width, yScale = (box.bottom - box.top) / result.height;
  const path = new scope.Path({ pathData: data, insert: false });
  path.flatten(0.2 / Math.max(xScale, yScale));
  const stroke = path.segments.map(({ point }) => [box.left + point.x * xScale, box.top + point.y * yScale]);
  if (stroke.length > 250_000) throw new Error('This Finitecurve drawing is too detailed. Try a lower resolution.');
  return [stroke];
}

export async function generate(project) {
  const box = opening(project.wall);
  const options = generationOptions(project);
  if (project.mode === 'cmyk' || project.mode === 'cmyk-zigzag') {
    const pixels = await raster(project, box, false);
    const separations = project.mode === 'cmyk-zigzag' ? colorZigzagSeparations : colorSeparations;
    return {
      ...compileColorDrawing(separations(pixels, box, project.spacing, options), project.wall),
      note: 'Color is an approximation. Actual tones depend on the marker and wall.',
    };
  }
  let input;
  let note = '';
  if (project.mode === 'path') {
    if (project.items.some(artwork => artwork.image)) throw new Error('Choose a generation mode for JPEG or PNG layers.');
    const { strokes, unsupported } = directPaths(project, options);
    input = strokes;
    if (unsupported) note = 'For SVG text and masked shapes, use Outline trace to follow the visible artwork.';
  } else {
    const pixels = await raster(project, box, options.liftOnTransparent || (project.mode === 'finite' && options.invert));
    if (project.mode === 'zigzag') input = zigzag(pixels, box, project.spacing, options);
    else if (project.mode === 'hatch') input = hatch(pixels, box, project.spacing);
    else if (project.mode === 'finite') input = await finiteCurve(pixels.canvas, box, options);
    else {
      const contours = outlines(pixels, box, options.despeckle);
      input = options.infill ? [...contours, ...crosshatch(contours, options.infill, true, box)] : contours;
    }
  }
  const clipped = clipStrokes(input, box);
  const ordered = project.mode === 'path' || project.mode === 'outline' ? orderStrokes(clipped, drawingHome(box)) : clipped;
  const drawing = compileDrawing(ordered, box);
  return { ...drawing, measures: drawingMeasures(drawing.strokes, project.wall), note };
}
