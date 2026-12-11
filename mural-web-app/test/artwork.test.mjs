import assert from 'node:assert/strict';
import test from 'node:test';
import { colorZigzagSeparations, generate, readArtworkFile } from '../artwork.mjs';
import { moveArtwork } from '../drawing.mjs';

test('raster imports verify the format and keep a cloneable image and its aspect ratio', async t => {
  globalThis.Image = class {
    async decode() {
      const response = await fetch(this.src);
      assert.match(response.headers.get('Content-Type'), /^image\/(png|jpeg)$/);
      this.naturalWidth = 240;
      this.naturalHeight = 120;
    }
  };
  t.after(() => { delete globalThis.Image; });
  const fixtures = [
    ['image.jpg', [255, 216, 255, 224], 'image/jpeg'],
    ['overlay.png', [137, 80, 78, 71, 13, 10, 26, 10], 'image/png'],
  ];
  for (const [filename, bytes, mime] of fixtures) {
    const layer = structuredClone(await readArtworkFile(new File([Uint8Array.from(bytes)], filename)));
    assert.equal(layer.image.type, mime);
    assert.equal(layer.ratio, 2);
    assert.deepEqual(new Uint8Array(await layer.image.arrayBuffer()), Uint8Array.from(bytes));
  }
  await assert.rejects(readArtworkFile(new File(['<svg/>'], 'wrong.jpg', { type: 'image/jpeg' })), /Choose a JPEG, PNG, or SVG/);
});

test('moving a layer changes paint order while preserving its wall placement', () => {
  const back = { id: 'back', x: -20, width: 35, bottom: 40 };
  const front = { id: 'front', x: 15, width: 50, bottom: 25 };
  const layers = [back, { id: 'middle' }, front];
  assert.equal(moveArtwork(layers, 'back', 'front', true), true);
  assert.deepEqual(layers.map(layer => layer.id), ['middle', 'front', 'back']);
  assert.equal(layers.at(-1), back);
  assert.equal(moveArtwork(layers, 'back', 'front', true), false);
  assert.equal(moveArtwork(layers, 'back', 'middle', false), true);
  assert.deepEqual(layers.map(layer => layer.id), ['back', 'middle', 'front']);
  assert.equal(layers.at(-1), front);
});

test('the raster preview paints mixed layers in order and traces the resulting pixels', async t => {
  const painted = [];
  globalThis.Image = class {
    async decode() { this.mime = (await fetch(this.src)).headers.get('Content-Type'); }
  };
  const canvas = { getContext() {
    return {
      fillRect() {},
      drawImage(image) { painted.push(image.mime); },
      getImageData() {
        const data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
        for (let index = 0; index < data.length; index += 4) {
          const shade = (index / 4) % canvas.width < canvas.width / 2 ? 255 : 127;
          data.set([shade, shade, shade, 255], index);
        }
        return { data };
      },
    };
  } };
  globalThis.document = { createElement: () => canvas };
  t.after(() => { delete globalThis.document; delete globalThis.Image; });
  const placement = { x: -60, width: 120, bottom: 0, ratio: 1 };
  const project = { wall: { span: 200, drop: 170 }, spacing: 6, mode: 'hatch', items: [
    { ...placement, id: 'photo', image: new Blob(['JPEG'], { type: 'image/jpeg' }) },
    { ...placement, id: 'vector', svg: '<svg/>' },
    { ...placement, id: 'overlay', image: new Blob(['PNG'], { type: 'image/png' }) },
  ] };
  const drawing = await generate(project);
  assert.deepEqual(painted, ['image/jpeg', 'image/svg+xml', 'image/png']);
  assert.ok(drawing.commands.includes('p1'));
  assert.ok(drawing.strokes.flat().every(([x]) => x >= 0));
  const rows = Map.groupBy(drawing.strokes, stroke => stroke[0][1]);
  for (const [index, paths] of [...rows.values()].entries()) {
    assert.ok(paths.every(([[x1, y1], [x2, y2]]) => y1 === y2 && Math.sign(x2 - x1) === (index % 2 ? -1 : 1)));
  }
  await assert.rejects(generate({ ...project, mode: 'path' }), /JPEG or PNG/);
});

test('zig-zag reverses strokes and their order on every other nonempty row', async t => {
  globalThis.Image = class { async decode() {} };
  const canvas = { getContext() {
    return {
      fillRect() {},
      drawImage() {},
      getImageData() {
        const data = new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(255);
        // At 5 mm spacing these are the first, third, and fourth sampled rows.
        for (const y of [3, 17, 24]) {
          for (const [start, end] of [[12, 36], [80, 120]]) {
            for (let x = start; x <= end; x++) data.fill(0, (y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3);
          }
        }
        return { data };
      },
    };
  } };
  globalThis.document = { createElement: () => canvas };
  t.after(() => { delete globalThis.document; delete globalThis.Image; });
  const drawing = await generate({ wall: { span: 200, drop: 170 }, mode: 'zigzag', spacing: 5, items: [
    { image: new Blob(['test image'], { type: 'image/png' }), x: -60, width: 120, bottom: 0, ratio: 1 },
  ] });
  const directions = drawing.strokes.map(path => Math.sign(path.at(-1)[0] - path[0][0]));
  assert.deepEqual(directions, [1, 1, -1, -1, 1, 1]);
  assert.ok(drawing.strokes[2][0][0] > drawing.strokes[3][0][0]);
});

test('CMYK zigzag generates angled ink passes and lifts through a white gap', async t => {
  globalThis.Image = class { async decode() {} };
  const canvas = { getContext() {
    return {
      fillRect() {},
      drawImage() {},
      getImageData() {
        const data = new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(255);
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            if (x < canvas.width * 0.4 || x > canvas.width * 0.6) {
              data.set([200, 85, 20, 255], (y * canvas.width + x) * 4);
            }
          }
        }
        return { data };
      },
    };
  } };
  globalThis.document = { createElement: () => canvas };
  t.after(() => { delete globalThis.document; delete globalThis.Image; });
  const project = {
    wall: { span: 200, drop: 170 },
    mode: 'cmyk-zigzag',
    spacing: 4,
    items: [{ image: new Blob(['test image'], { type: 'image/jpeg' }), x: -60, width: 120, bottom: 0, ratio: 1 }],
  };
  const drawing = await generate(project);
  assert.deepEqual(drawing.passes.map(({ code }) => code), ['Y', 'M']);
  assert.deepEqual(drawing.commands.split('\n').filter(line => line.startsWith('c')), ['cY', 'cM']);
  assert.ok(drawing.strokes.every(path => path.every(([x]) => x < -10) || path.every(([x]) => x > 10)));
  assert.ok(drawing.strokes.every(path => path.every(([x, y]) => x >= -60 && x <= 60 && y >= 50 && y <= 170)));
  const yellow = drawing.strokes.slice(0, drawing.passes[0].count);
  const magenta = drawing.strokes.slice(drawing.passes[0].count);
  assert.ok(yellow.some(path => path.length > 4));
  assert.ok(magenta.some(path => Math.abs(path[0][1] - path.at(-1)[1]) > 15));
  assert.ok(yellow.every(path => Math.abs(path[0][1] - path.at(-1)[1]) < 6));
  const rotated = await generate({ ...project, generation: { 'cmyk-zigzag': { angle: 45 } } });
  assert.ok(rotated.strokes.slice(0, rotated.passes[0].count).some(path =>
    Math.abs(path[0][1] - path.at(-1)[1]) > 15));
});

test('a single CMYK zigzag changes amplitude as the ink tone changes along the row', () => {
  const width = 160, rows = 48;
  const data = new Uint8ClampedArray(width * rows * 4);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const blue = x < width / 2 ? 175 : 45;
      data.set([255, 255, blue, 255], (y * width + x) * 4);
    }
  }
  const { Y } = colorZigzagSeparations(
    { width, rows, scale: 1, data },
    { left: -80, right: 80, top: 0, bottom: 48, width },
    4,
  );
  const row = Y.find(path =>
    path.some(([x, y]) => x < -50 && y > 20 && y < 30) && path.some(([x]) => x > 50));
  assert.ok(row, 'a single path should cross both parts of the tone field');
  const peakToPeak = points => {
    const heights = points.map(([, y]) => y);
    return Math.max(...heights) - Math.min(...heights);
  };
  const light = peakToPeak(row.filter(([x]) => x < -10));
  const dark = peakToPeak(row.filter(([x]) => x > 10));
  assert.ok(light > 0.5);
  assert.ok(dark > 3.5 * light);
});

test('Finitecurve inverts the artwork before adding the white wall', async t => {
  globalThis.Image = class { async decode() {} };
  globalThis.Worker = class {
    postMessage({ options }) {
      assert.equal(options.invert, false);
      this.onmessage({ data: { svg: '', width: 1, height: 1 } });
    }
    terminate() {}
  };
  let painted;
  const canvas = {
    getContext() {
      return {
        fillRect() { assert.fail('Flattening on white before inverting would darken the wall.'); },
        drawImage() {},
        getImageData() {
          return { data: Uint8ClampedArray.of(0, 0, 0, 0, 220, 150, 100, 128, 240, 190, 110, 255) };
        },
        putImageData({ data }) { painted = [...data]; },
      };
    },
    toBlob(callback) { callback(new Blob(['test raster'])); },
  };
  globalThis.document = { createElement: () => canvas };
  t.after(() => { delete globalThis.document; delete globalThis.Image; delete globalThis.Worker; });
  await generate({ wall: { span: 200, drop: 170 }, mode: 'finite', generation: { finite: { invert: true } },
    items: [{ image: new Blob(['image'], { type: 'image/png' }), x: -60, width: 120, bottom: 0, ratio: 1 }] });
  assert.deepEqual(painted, [255, 255, 255, 255, 145, 180, 205, 255, 15, 65, 145, 255]);
});
