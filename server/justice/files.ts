import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { config } from '../config.js';
import { writePrivate } from '../secure-fs.js';
import type { JusticeView } from '../../shared/types.js';
import { cleanText } from '../ai/untrusted.js';
import { JusticeInputError } from './people.js';

/**
 * The platform's own files. They are not in Git (the repository Render deploys from is public, and these are only for
 * people who signed in): the user uploads the platform's zip in Admin, and they are kept on the server's disk.
 */
const NAMES = ['index.html', 'catalog.json', 'journeys.json', 'design.json', 'thumb.png', ...Array.from({ length: 8 }, (_, i) => `io/${i}.json`)];
/** Served when the zip has them; the page works without them. */
const OPTIONAL = ['kpis.json', 'VERSION.txt'];
const KNOWN = [...NAMES, ...OPTIONAL];
const MAX_FILE = 5_000_000;
const root = () => path.join(config.dataDir, 'platform');

/** A platform file by its web path, or undefined for anything that is not one of them. */
export function platformFile(name: string): string | undefined {
  if (!KNOWN.includes(name)) return undefined;
  const file = path.join(root(), name);
  return fs.existsSync(file) ? file : undefined;
}

/** What a page calls itself, and its size: enough to tell the platform from some other page. */
const about = (page: Buffer) => ({ title: cleanText(page.toString('utf8').match(/<title>([^<]*)/i)?.[1] ?? '', 80), kb: Math.max(1, Math.round(page.length / 1024)) });

export function filesStatus(): JusticeView['files'] {
  const found = NAMES.map(platformFile).filter((f): f is string => Boolean(f));
  return { ready: found.length === NAMES.length, count: found.length, ...(found.length ? { uploadedAt: fs.statSync(found[0]).mtime.toISOString(), ...about(fs.readFileSync(found[0])) } : {}) };
}

/** The platform's files out of a zip. Only the known names are read; one folder around them all is fine. */
export function readZip(zip: Buffer): Map<string, Buffer> {
  const bad = () => new JusticeInputError('That zip file could not be read.');
  // The directory at the end of a zip lists every file in it.
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > zip.length) throw bad();
  const out = new Map<string, Buffer>();
  try {
    let at = zip.readUInt32LE(end + 16);
    for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
      if (zip.readUInt32LE(at) !== 0x02014b50) throw bad();
      const method = zip.readUInt16LE(at + 10);
      const packed = zip.readUInt32LE(at + 20);
      const nameLength = zip.readUInt16LE(at + 28);
      const local = zip.readUInt32LE(at + 42);
      const full = zip.toString('utf8', at + 46, at + 46 + nameLength);
      at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
      if (full.startsWith('__MACOSX/')) continue;
      const name = KNOWN.find((x) => full === x || (full.endsWith(`/${x}`) && !full.slice(0, -x.length - 1).includes('/')));
      if (!name) continue;
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + packed);
      out.set(name, method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: MAX_FILE }));
    }
  } catch {
    throw bad();
  }
  return out;
}

/** Checks the whole zip, then puts it in place of what was there. */
export function installZip(zip: Buffer): void {
  const files = readZip(zip);
  const missing = NAMES.filter((n) => !files.has(n));
  if (missing.length) throw new JusticeInputError(`The zip is missing: ${missing.join(', ')}`);
  // A sign-in page zipped together with the platform's data has every name too, but it never opens the data.
  const page = files.get('index.html')!;
  if (!page.includes('catalog.json')) {
    const { title, kb } = about(page);
    throw new JusticeInputError(`Wrong file, nothing was changed. Its page is "${title || 'without a title'}" (${kb} KB), not the platform itself. Choose the full platform zip.`);
  }
  for (const [name, data] of files) {
    if (data.length > MAX_FILE) throw new JusticeInputError(`${name} is too big.`);
    if (name.endsWith('.json')) {
      try {
        JSON.parse(data.toString('utf8'));
      } catch {
        throw new JusticeInputError(`${name} is not valid JSON.`);
      }
    }
  }
  for (const [name, data] of files) writePrivate(path.join(root(), name), data);
  // One left from an older zip would not match the new page.
  for (const name of OPTIONAL) if (!files.has(name)) fs.rmSync(path.join(root(), name), { force: true });
}
