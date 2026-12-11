import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const secret = join(root, '.ota-password');
if (!existsSync(secret)) writeFileSync(secret, `${randomBytes(24).toString('hex')}\n`, { flag: 'wx' });
const password = readFileSync(secret, 'utf8').trim();
if (!/^[a-f0-9]{48}$/.test(password)) throw new Error('The stored OTA password has an invalid format.');
const hash = createHash('md5').update(password).digest('hex');
writeFileSync(join(root, 'src', 'ota_secrets.h'), `#pragma once\n#define MURAL_OTA_PASSWORD_HASH "${hash}"\n`);

const data = join(root, 'data');
const index = join(data, 'www', 'index.html.gz');
if (!existsSync(index)) {
  const original = readFileSync(new URL('../firmware-mks-dlc32.bin', import.meta.url));
  let partition;
  for (let entry = 0x8000; original.readUInt16LE(entry) === 0x50aa; entry += 32) {
    const label = original.subarray(entry + 12, entry + 28).toString().split('\0')[0];
    if (label === 'spiffs') {
      partition = { start: original.readUInt32LE(entry + 4), length: original.readUInt32LE(entry + 8) };
      break;
    }
  }
  if (!partition || partition.start + partition.length > original.length) throw new Error('LittleFS is missing from the stock firmware image.');
  const scratch = join(root, '.pio');
  mkdirSync(scratch, { recursive: true });
  mkdirSync(data, { recursive: true });
  const filesystem = join(scratch, 'stock-littlefs.bin');
  writeFileSync(filesystem, original.subarray(partition.start, partition.start + partition.length));
  const platform = process.env.PLATFORMIO_CORE_DIR || join(homedir(), '.platformio');
  const mklittlefs = join(platform, 'packages', 'tool-mklittlefs', 'mklittlefs.exe');
  const unpack = spawnSync(mklittlefs, ['-u', 'data', '-b', '4096', '-p', '256', '-s', String(partition.length), filesystem], { cwd: root, stdio: 'inherit' });
  if (unpack.error || unpack.status !== 0 || !existsSync(index)) throw new Error('Could not unpack the original Mural web app.');
}
console.log('OTA credential and Mural web assets are ready.');
