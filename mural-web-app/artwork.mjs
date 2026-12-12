import { frame, rotationFor, rotatePoint, clipStrokes, opening, compileDrawing, drawingMeasures, drawingHome, orderStrokes, CMYK_INKS, compileColorDrawing } from './drawing.mjs';

const infill = { key: 'infill', label: 'Infill density', min: 0, max: 4, value: 0 };
const amplitude = { key: 'amplitude', label: 'Amplitude', min: 0, max: 10, step: 0.5, value: 0, unit: ' mm', zero: 'Auto' };
const scanAngle = { key: 'angle', label: 'Angle', min: -90, max: 90, step: 5, value: 0, unit: '°' };
const zigzagToneSettings = [
  { key: 'brightness', label: 'Brightness', min: -100, max: 100, step: 5, value: 0 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 5, value: 0 },
  { key: 'blackPoint', label: 'Black point', min: 0, max: 90, step: 5, value: 0, unit: '%' },
  { key: 'whitePoint', label: 'White point', min: 10, max: 100, step: 5, value: 100, unit: '%' },
  { key: 'gamma', label: 'Gamma', min: 0.3, max: 3, step: 0.1, value: 1 },
];
const linkRows = { key: 'linkRows', label: 'Link nearby rows with pen down', value: false };
const blackOutline = { key: 'blackOutline', label: 'Add black outline', value: false };
// Start with PNG Test's contrast and brightness, which leave room for the wall to show through.
const colorZigzagSettings = [
  amplitude,
  { ...scanAngle, label: 'Angle offset' },
  ...zigzagToneSettings.map(setting => ({ ...setting, value:
    setting.key === 'contrast' ? 75 : setting.key === 'brightness' ? -5 : setting.value })),
  linkRows,
  blackOutline,
];
const colorZigzagDefaults = Object.fromEntries(colorZigzagSettings.map(({ key, value }) => [key, value]));
export const generationSettings = {
  path: [infill, { key: 'flatten', label: 'Flatten overlapping filled shapes', value: false }],
  outline: [infill, { key: 'despeckle', label: 'Despeckle', min: 0, max: 200, value: 0 }],
  zigzag: [
    amplitude,
    scanAngle,
    ...zigzagToneSettings,
    { key: 'liftOnTransparent', label: 'Lift on transparent areas', value: false },
    linkRows,
  ],
  cmyk: [blackOutline],
  'cmyk-zigzag': colorZigzagSettings,
  'marker-palette': [amplitude, scanAngle, ...zigzagToneSettings],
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
    const rotation = rotationFor(artwork, placement);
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
        const x = placement.x + point.x * scale;
        const y = placement.y + point.y * scale;
        return rotation.angle ? rotatePoint(x, y, rotation) : [x, y];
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
    const { angle, radians, cx, cy } = rotationFor(artwork, placement);
    const url = artworkUrl(artwork);
    try {
      const image = await decode(url);
      const width = placement.width * scale, height = placement.height * scale;
      if (angle) {
        context.save();
        context.translate((cx - box.left) * scale, (cy - box.top) * scale);
        context.rotate(radians);
        context.drawImage(image, -width / 2, -height / 2, width, height);
        context.restore();
      } else {
        context.drawImage(image, (placement.x - box.left) * scale, (placement.y - box.top) * scale, width, height);
      }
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

function inkSampler({ width, data }, code) {
  const channel = code === 'C' ? 0 : code === 'M' ? 1 : 2;
  return (x, y) => {
    const i = 4 * (y * width + x);
    const white = Math.max(data[i], data[i + 1], data[i + 2]);
    if (code === 'K') return 1 - white / 255;
    return white ? 1 - data[i + channel] / white : 0;
  };
}

export function colorSeparations(pixels, box, spacing) {
  const { width, rows, scale } = pixels;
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
    const coverage = inkSampler(pixels, code);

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
        const px = Math.floor((x - box.left) * scale);
        const py = Math.floor((y - box.top) * scale);
        const marked = column <= cells && px >= 0 && px < width && py >= 0 && py < rows &&
          coverage(px, py) > (bayer[(row & 3) * 4 + screenColumn] + 0.5) / 16;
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

export function colorZigzagSeparations(pixels, box, spacing, options = colorZigzagDefaults) {
  return Object.fromEntries(CMYK_INKS.map(({ code }) => {
    const angle = ((zigzagAngles[code] + options.angle + 270) % 180) - 90;
    // Each ink is a grayscale input to the same renderer as Horizontal zig-zag.
    const inkPixels = { ...pixels, dark: inkSampler(pixels, code) };
    return [code, zigzag(inkPixels, box, spacing, { ...options, angle })];
  }));
}

const linearSrgb = Array.from({ length: 256 }, (_, value) => {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});

function oklabFromLinear(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}

const paperLab = oklabFromLinear(1, 1, 1);
const colorDistance = ([l, a, b], [otherL, otherA, otherB]) => (l - otherL) ** 2 + (a - otherA) ** 2 + (b - otherB) ** 2;
const markerInks = markers => markers.filter(({ color }) => /^#[0-9a-f]{6}$/i.test(color))
  .map(({ id, name, color }) => ({ code: id, name, color }));

const MARKER_WIDTH = 2;
const COVERAGE_LEVELS = 16;
const clampUnit = value => Math.max(0, Math.min(1, value));

function markerTone(red, green, blue) {
  const r = linearSrgb[red], g = linearSrgb[green], b = linearSrgb[blue];
  const lab = oklabFromLinear(r, g, b);
  const hue = (Math.atan2((green - blue) * Math.sqrt(3) / 2, red - (green + blue) / 2) * 180 / Math.PI + 360) % 360;
  const cool = Math.min(clampUnit((hue - 58) / 23), clampUnit((290 - hue) / 35));
  return { r, g, b, lab, hue, temperature: 1 - 2 * cool, chroma: Math.hypot(lab[1], lab[2]) };
}

function markerTint({ r, g, b }, coverage) {
  return oklabFromLinear(1 - coverage * (1 - r), 1 - coverage * (1 - g), 1 - coverage * (1 - b));
}

function markerHueError(target, ink) {
  const difference = Math.abs(target.hue - ink.hue);
  const hueShift = Math.max(0, Math.min(difference, 360 - difference) - 20) / 20;
  const temperatureShift = Math.max(0, -target.temperature * ink.temperature);
  return ((hueShift + temperatureShift) * Math.min(target.chroma, ink.chroma)) ** 2;
}

function blankError(tone) {
  // Leave near-white neutrals bare. Recognizable pastel hues can still get ink.
  const tolerance = 0.06 * (1 - clampUnit(tone.chroma / 0.035));
  return Math.max(0, colorDistance(tone.lab, paperLab) - tolerance ** 2);
}

function zigzagPitch(spacing, scale) {
  const gap = Math.max(2, Math.round(spacing * scale));
  return { gap, step: Math.max(1, Math.round(gap / 2)) };
}

function markerScreen(spacing, scale, options) {
  const { gap, step } = zigzagPitch(spacing, scale);
  const sampleMm = step / scale;
  const lineCoverage = MARKER_WIDTH * scale / gap;
  const maxAmplitude = options.amplitude || spacing * 0.46;
  const samplesPerCell = Math.max(2, Math.round(8 / sampleMm));
  return (coverage, row, column) => {
    if (coverage <= 0) return -1;
    if (coverage >= lineCoverage) {
      return Math.min(maxAmplitude, sampleMm / 2 * Math.sqrt((coverage / lineCoverage) ** 2 - 1));
    }
    // Keep neighboring samples together for fewer pen lifts in pale areas.
    const cell = (Math.floor(column / samplesPerCell) + (row >> 2)) & 3;
    const threshold = (bayer[(row & 3) * 4 + cell] + 0.5) / 16;
    return coverage / lineCoverage > threshold ? 0 : -1;
  };
}

function markerProfile({ color }) {
  const rgb = Number.parseInt(color.slice(1), 16);
  const tone = markerTone(rgb >> 16, rgb >> 8 & 255, rgb & 255);
  // Choose the pigment independently of the spacing and amplitude used to draw it.
  const tints = Array.from({ length: COVERAGE_LEVELS }, (_, i) => {
    const coverage = (i + 1) / COVERAGE_LEVELS;
    return { lab: markerTint(tone, coverage), coverage };
  });
  return { tone, tints };
}

function closestTint(target, profile) {
  let best;
  let error = Infinity;
  for (const tint of profile.tints) {
    const difference = colorDistance(target.lab, tint.lab);
    if (difference < error) {
      best = tint;
      error = difference;
    }
  }
  return { coverage: best.coverage, error: error + markerHueError(target, profile.tone) };
}

function markerSeparations(pixels, box, spacing, options, inks) {
  const screen = markerScreen(spacing, pixels.scale, options);
  const profiles = inks.map(markerProfile);
  const matches = new Map();
  const { data, width } = pixels;
  function match(x, y) {
    const index = (y * width + x) * 4;
    const r = data[index], g = data[index + 1], b = data[index + 2];
    const rgb = (r << 16) + (g << 8) + b;
    const cached = matches.get(rgb);
    if (cached) return cached;

    const tone = markerTone(r, g, b);
    let closest = blankError(tone);
    let result = { marker: -1, coverage: 0 };
    if (closest) {
      for (const [marker, profile] of profiles.entries()) {
        const { error, coverage } = closestTint(tone, profile);
        if (error < closest) {
          closest = error;
          result = { marker, coverage };
        }
      }
    }
    matches.set(rgb, result);
    return result;
  }

  return Object.fromEntries(inks.map(({ code }, marker) => {
    const dark = (x, y) => {
      const sample = match(x, y);
      return sample.marker === marker ? sample.coverage : 0;
    };
    return [code, zigzag({ ...pixels, dark }, box, spacing, options, screen)];
  }));
}

function markerDrawing(pixels, box, project, options, inks, { previewOnly = false } = {}) {
  const separations = inks.length ? markerSeparations(pixels, box, project.spacing, options, inks) : {};
  return compileColorDrawing(separations, project.wall, { inks, previewOnly, markerPalette: true });
}

function scaledCanvas(width, height, maxSize) {
  const canvas = document.createElement('canvas');
  const scale = maxSize / Math.max(width, height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

function artworkCrop(pixels) {
  const { width, rows, data } = pixels;
  let left = width, top = rows, right = -1, bottom = -1;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (Math.min(data[i], data[i + 1], data[i + 2]) >= 248) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw new Error('Place visible artwork in the drawable area first.');
  const padding = Math.max(2, Math.round(0.025 * Math.max(right - left, bottom - top)));
  left = Math.max(0, left - padding);
  top = Math.max(0, top - padding);
  right = Math.min(width, right + 1 + padding);
  bottom = Math.min(rows, bottom + 1 + padding);
  return { left, top, width: right - left, height: bottom - top };
}

function sampleColors(image, size = 96) {
  const probe = scaledCanvas(image.width, image.height, size);
  const context = probe.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, probe.width, probe.height);
  return context.getImageData(0, 0, probe.width, probe.height).data;
}

function colorSamples(data) {
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.min(r, g, b) >= 248) continue;
    const key = ((r >> 4) << 8) + ((g >> 4) << 4) + (b >> 4);
    const bin = bins.get(key) ?? { r: 0, g: 0, b: 0, weight: 0 };
    bin.r += r;
    bin.g += g;
    bin.b += b;
    bin.weight++;
    bins.set(key, bin);
  }
  return [...bins.values()].map(({ r, g, b, weight }) => ({
    tone: markerTone(Math.round(r / weight), Math.round(g / weight), Math.round(b / weight)), weight,
  }));
}

function colorRegionWeights(costs, paper, weights) {
  const regions = new Array(costs.length + 1).fill(0);
  const group = weights.map((weight, sample) => {
    let best = paper[sample];
    let region = costs.length;
    for (let marker = 0; marker < costs.length; marker++) {
      const error = costs[marker][sample];
      if (error < best) { best = error; region = marker; }
    }
    regions[region] += weight;
    return region;
  });
  const largest = Math.max(...regions);
  // Give distinct accent colors some influence even when a large adjoining area dominates the pixel count.
  return weights.map((weight, sample) => group[sample] === costs.length ? weight :
    weight * Math.min(2.5, Math.sqrt(largest / regions[group[sample]])));
}

function paletteToneError(palette, costsByCode, paper, weights) {
  const losses = palette.map(ink => costsByCode.get(ink.code));
  let error = 0, total = 0;
  for (let i = 0; i < paper.length; i++) {
    let least = paper[i];
    for (const marker of losses) least = Math.min(least, marker[i]);
    error += least * weights[i];
    total += weights[i];
  }
  return total ? 100 * Math.sqrt(error / total) : 0;
}

async function yieldPaletteSearch(signal) {
  await new Promise(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
}

export async function searchMarkerCombinations(costs, paper, weights, maxMarkers, signal) {
  const limit = Math.min(maxMarkers, costs.length);
  const best = Array.from({ length: limit }, () => []);
  const finalists = 6;
  let possible = 0, countAtSize = 1;
  for (let size = 1; size <= limit; size++) {
    countAtSize *= (costs.length - size + 1) / size;
    possible += countAtSize;
    if (possible > 200_000) break;
  }
  const exact = possible <= 200_000;
  const score = (previous, costsHere, next) => {
    let loss = 0;
    for (let i = 0; i < weights.length; i++) {
      next[i] = Math.min(previous[i], costsHere[i]);
      loss += next[i] * weights[i];
    }
    return loss;
  };
  function keep(ranked, indices, loss, capacity = finalists, nearest) {
    if (ranked.length === capacity && loss >= ranked.at(-1).loss) return;
    ranked.push({ indices: [...indices], loss, nearest: nearest?.slice() });
    ranked.sort((a, b) => a.loss - b.loss || a.indices.length - b.indices.length);
    if (ranked.length > capacity) ranked.pop();
  }

  if (exact) {
    const memory = [paper, ...best.map(() => new Float64Array(paper.length))];
    const selected = [];
    function visit(index) {
      const depth = selected.length;
      const loss = score(memory[depth], costs[index], memory[depth + 1]);
      selected.push(index);
      keep(best[depth], selected, loss);
      if (selected.length < limit) {
        for (let next = index + 1; next < costs.length; next++) visit(next);
      }
      selected.pop();
    }
    for (let index = 0; index < costs.length && limit; index++) {
      await yieldPaletteSearch(signal);
      visit(index);
    }
  } else {
    // Keep multiple promising paths through larger libraries so one early choice cannot lock the search.
    let frontier = [{ indices: [], nearest: paper }];
    const nextLosses = new Float64Array(paper.length);
    for (let depth = 0; depth < limit; depth++) {
      const ranked = [];
      const seen = new Set();
      await yieldPaletteSearch(signal);
      for (const { indices, nearest } of frontier) {
        for (let index = 0; index < costs.length; index++) {
          if (indices.includes(index)) continue;
          const set = [...indices, index].sort((a, b) => a - b);
          const key = set.join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          keep(ranked, set, score(nearest, costs[index], nextLosses), 40, nextLosses);
        }
      }
      best[depth] = ranked.slice(0, finalists);
      frontier = ranked;
    }
  }
  return { exact, combinations: best.flat().map(({ indices }) => indices) };
}

function renderMarkerComparison(drawing, crop, pixels, box) {
  const canvas = scaledCanvas(crop.width, crop.height, 480);
  const context = canvas.getContext('2d');
  const scale = pixels.scale * canvas.width / crop.width;
  context.scale(scale, scale);
  context.translate(-box.left - crop.left / pixels.scale, -box.top - crop.top / pixels.scale);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.lineWidth = MARKER_WIDTH;
  let offset = 0;
  for (const pass of drawing.passes) {
    context.strokeStyle = pass.color;
    context.beginPath();
    for (const stroke of drawing.strokes.slice(offset, offset + pass.count)) {
      context.moveTo(...stroke[0]);
      for (let i = 1; i < stroke.length; i++) context.lineTo(...stroke[i]);
    }
    context.stroke();
    offset += pass.count;
  }
  return canvas;
}

export function markerPreviewError(target, rendered) {
  let error = 0;
  for (let i = 0; i < rendered.length; i += 4) {
    const original = markerTone(target[i], target[i + 1], target[i + 2]);
    const coverage = rendered[i + 3] / 255;
    if (!coverage) {
      error += Math.sqrt(blankError(original));
      continue;
    }
    const ink = markerTone(rendered[i], rendered[i + 1], rendered[i + 2]);
    const tint = markerTint(ink, coverage);
    error += Math.sqrt(colorDistance(original.lab, tint) + coverage * markerHueError(original, ink));
  }
  return 400 * error / target.length;
}

export async function compareMarkerPalettes(project, markers, maxMarkers, { signal, progress } = {}) {
  const inks = markerInks(markers);
  if (!inks.length) throw new Error('Add markers in Colors before comparing palettes.');
  const limit = Math.max(1, Math.min(Math.floor(maxMarkers), inks.length));
  const minimum = Math.min(3, limit);
  const box = opening(project.wall);
  const pixels = await raster(project, box, false);
  signal?.throwIfAborted();
  const crop = artworkCrop(pixels);
  const source = scaledCanvas(crop.width, crop.height, 480);
  source.getContext('2d').drawImage(pixels.canvas, crop.left, crop.top, crop.width, crop.height, 0, 0, source.width, source.height);
  const reference = sampleColors(source);
  const samples = colorSamples(reference);
  const options = generationOptions(project);
  const costs = inks.map(markerProfile).map(profile => samples.map(({ tone }) => closestTint(tone, profile).error));
  const paper = samples.map(({ tone }) => blankError(tone));
  const weights = colorRegionWeights(costs, paper, samples.map(sample => sample.weight));
  const costsByCode = new Map(inks.map(({ code }, index) => [code, costs[index]]));
  progress?.('Comparing marker combinations…');
  const search = await searchMarkerCombinations(costs, paper, weights, limit, signal);
  const finalists = search.combinations.filter(indices => indices.length >= minimum);

  const spacing = Math.max(1, Math.min(20, Number(project.spacing) || 4));
  const evaluationSize = Math.min(96, Math.max(16, Math.round(Math.max(crop.width, crop.height) / (pixels.scale * spacing * 1.25))));
  const target = sampleColors(source, evaluationSize);
  const bestByCount = new Map();
  for (const [index, indices] of finalists.entries()) {
    progress?.(`Rendering finalist ${index + 1} of ${finalists.length}…`);
    await yieldPaletteSearch(signal);
    const palette = indices.map(position => inks[position]);
    const drawing = markerDrawing(pixels, box, project, options, palette, { previewOnly: true });
    if (!drawing.passes.length) continue;
    const canvas = renderMarkerComparison(drawing, crop, pixels, box);
    const colorSample = sampleColors(canvas, evaluationSize);
    const inkError = markerPreviewError(target, colorSample);
    const toneError = paletteToneError(palette, costsByCode, paper, weights);
    const error = 0.7 * toneError + 0.3 * inkError;
    const count = palette.length;
    if (error < (bestByCount.get(count)?.error ?? Infinity)) {
      bestByCount.set(count, { canvas, error, used: drawing.passes.length,
        markers: palette.map(({ code, name, color }) => ({ id: code, name, color })) });
    }
  }
  const choices = Array.from({ length: limit - minimum + 1 }, (_, index) => {
    const count = limit - index;
    return { count, ...bestByCount.get(count) };
  });
  return { source, exact: search.exact, choices };
}

function inkToneCurve(options) {
  const contrast = (259 * (options.contrast + 255)) / (255 * (259 - options.contrast));
  const black = options.blackPoint / 100, white = Math.max(black + 0.01, options.whitePoint / 100);
  return darkness => {
    const luma = ((1 - darkness + options.brightness * 0.005 - 0.5) * contrast + 0.5 - black) / (white - black);
    return (1 - clampUnit(luma)) ** options.gamma;
  };
}

function scanField({ width, rows, dark, alpha, scale }, box, options, { preserveBlank = false } = {}) {
  const angle = options.angle * Math.PI / 180;
  const sine = Math.sin(angle), cosine = Math.cos(angle);
  const adjustTone = inkToneCurve(options);
  const rotatedWidth = angle ? Math.ceil(cosine * width + Math.abs(sine) * rows) : width;
  const rotatedHeight = angle ? Math.ceil(cosine * rows + Math.abs(sine) * width) : rows;
  function point(x, y) {
    if (!angle) return [x, y];
    const dx = x - rotatedWidth / 2, dy = y - rotatedHeight / 2;
    return [width / 2 + cosine * dx - sine * dy, rows / 2 + sine * dx + cosine * dy];
  }

  function shade(x, y) {
    let [px, py] = point(x, y);
    px = Math.floor(px);
    py = Math.floor(py);
    if (px < 0 || py < 0 || px >= width || py >= rows || (options.liftOnTransparent && !alpha(px, py))) return 0;
    const darkness = dark(px, py);
    // Palette passes use zero for pixels assigned to the wall or another marker.
    return preserveBlank && darkness === 0 ? 0 : adjustTone(darkness);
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

function zigzag(pixels, box, spacing, options, coverageAmplitude) {
  const strokes = [];
  const { scale } = pixels;
  const { width, height, shade, wallPoint } = scanField(pixels, box, options, { preserveBlank: Boolean(coverageAmplitude) });
  const { gap, step } = zigzagPitch(spacing, scale);
  const maxAmplitude = options.amplitude || spacing * 0.46;
  let reverseRow = false;
  let previousRowY = -Infinity;
  for (let y = gap / 2, rowIndex = 0; y < height; y += gap, rowIndex++) {
    const row = [];
    let stroke = [];
    let sign = 1;
    for (let x = 0, column = 0; x <= width; x += step, column++) {
      const darkness = shade(x, y);
      const amplitude = coverageAmplitude ? coverageAmplitude(darkness, rowIndex, column) :
        (darkness > 0.045 ? maxAmplitude * darkness : -1);
      if (amplitude >= 0) {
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
  if (project.mode === 'marker-palette') {
    const inks = markerInks(project.markers ?? []);
    const pixels = inks.length ? await raster(project, box, false) : null;
    return { ...markerDrawing(pixels, box, project, options, inks),
      note: inks.length ? 'Shading is estimated from your saved swatches and the amount of wall left visible.' : 'Select at least one project marker.' };
  }
  if (project.mode === 'cmyk' || project.mode === 'cmyk-zigzag') {
    const pixels = await raster(project, box, false);
    const separate = project.mode === 'cmyk-zigzag' ? colorZigzagSeparations : colorSeparations;
    const separations = separate(pixels, box, project.spacing, options);
    if (options.blackOutline) {
      const { data, width, rows } = pixels;
      const dark = (x, y) => {
        if (x < 0 || x >= width || y < 0 || y >= rows) return 0;
        const index = (y * width + x) * 4;
        // Include saturated light inks such as yellow that a grayscale trace would miss.
        return 1 - Math.min(data[index], data[index + 1], data[index + 2]) / 255;
      };
      separations.K = separations.K.concat(outlines({ ...pixels, dark }, box, 0));
    }
    return {
      ...compileColorDrawing(separations, project.wall),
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
