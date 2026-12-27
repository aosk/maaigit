import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/justice-files', MAAI_DATA_FILE: '/tmp/claude-0/justice-files/store.json' });
});
import { filesStatus, installSkill, installZip, platformFile, readZip } from './files';
import { kb, kbReady, kbStatus } from './search';

/** A small zip, written by hand. */
function zipOf(files: Record<string, string>, deflate = true): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name);
    const data = deflate ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(deflate ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(Buffer.byteLength(text), 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, n, data);
    directory.push(entry, n);
    at += 30 + n.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}
const FILES: Record<string, string> = { 'index.html': '<title>المنصة</title><script>fetch("catalog.json")</script>', 'thumb.png': 'x', ...Object.fromEntries(['catalog', 'journeys', 'design', ...Array.from({ length: 8 }, (_, i) => `io/${i}`)].map((n) => [`${n}.json`, '{}'])) };

beforeEach(() => fs.rmSync('/tmp/claude-0/justice-files/platform', { recursive: true, force: true }));

describe('the platform files', () => {
  it('are taken from a zip, packed or not, inside a folder or not', () => {
    expect(filesStatus()).toEqual({ ready: false, count: 0 });
    installZip(zipOf(FILES));
    expect(filesStatus()).toMatchObject({ ready: true, count: 13, title: 'المنصة', kb: 1 });
    expect(fs.readFileSync(platformFile('index.html')!, 'utf8')).toContain('المنصة');
    installZip(zipOf(Object.fromEntries(Object.entries(FILES).map(([n, t]) => [`justice/${n}`, t.replace('المنصة', 'جديد')])), false));
    expect(fs.readFileSync(platformFile('index.html')!, 'utf8')).toContain('جديد');
  });
  it('never reads other names, so a zip cannot write outside its folder', () => {
    expect([...readZip(zipOf({ '../../evil.js': 'x', '../index.html': 'x', 'a/b/index.html': 'x', 'io/0.json': '{}' })).keys()].sort()).toEqual(['index.html', 'io/0.json']);
    expect(platformFile('../store.json')).toBeUndefined();
  });
  it('refuses a zip whose page is not the platform, says which page it is, and keeps what was there', () => {
    installZip(zipOf(FILES));
    expect(() => installZip(zipOf({ ...FILES, 'index.html': '<title>الدخول</title><a href="/justice/">دخول</a>' }))).toThrow('"الدخول" (1 KB)');
    expect(filesStatus().title).toBe('المنصة');
  });
  it('keeps the indicators file when the zip has one, and drops an old one when it does not', () => {
    installZip(zipOf({ ...FILES, 'kpis.json': '{}' }));
    expect(platformFile('kpis.json')).toBeDefined();
    expect(filesStatus()).toMatchObject({ ready: true, count: 13 });
    installZip(zipOf(FILES));
    expect(platformFile('kpis.json')).toBeUndefined();
    expect(filesStatus().ready).toBe(true);
  });
  it('keeps the version file, and leaves out whatever else the zip carries', () => {
    installZip(zipOf({ 'VERSION.txt': '46', 'skill/x/VERSION.txt': 'other', 'skill/x.skill': 'x', ...Object.fromEntries(Object.entries({ ...FILES, 'VERSION.txt': '46' }).map(([n, t]) => [`platform/${n}`, t])) }));
    expect(fs.readFileSync(platformFile('VERSION.txt')!, 'utf8')).toBe('46');
    expect(fs.readdirSync('/tmp/claude-0/justice-files/platform').sort()).toEqual(['VERSION.txt', 'catalog.json', 'design.json', 'index.html', 'io', 'journeys.json', 'thumb.png']);
    installZip(zipOf(FILES));
    expect(platformFile('VERSION.txt')).toBeUndefined();
  });
  it('refuses a broken or incomplete zip and keeps what was there', () => {
    installZip(zipOf(FILES));
    expect(() => installZip(Buffer.from('not a zip'))).toThrow('could not be read');
    expect(() => installZip(zipOf({ 'index.html': 'new' }))).toThrow('missing');
    expect(() => installZip(zipOf({ ...FILES, 'design.json': '{' }))).toThrow('design.json');
    expect(fs.readFileSync(platformFile('index.html')!, 'utf8')).toContain('المنصة');
  });
});

const KB_ROWS = [
  { g: 'نظرة عامة', t: 'فئات المنصة', id: 'home', x: 'المنصة فيها خمسة أقسام.', ov: 1 },
  ...Array.from({ length: 25 }, (_, i) => ({ g: 'شرح الخدمات', t: `خدمة ${i}`, id: `svc-${i}`, x: `شرح الخدمة رقم ${i} وخطواتها وشروطها.` })),
];
const skillZip = (rows: unknown[] = KB_ROWS, version = 'الإصدار: 48\nالأقسام: 362\n') =>
  zipOf({ 'justice-strategy-platform/VERSION.txt': version, 'justice-strategy-platform/data/kb.jsonl': rows.map((r) => JSON.stringify(r)).join('\n') + '\n' }, false);

describe('the consultant knowledge base (skill)', () => {
  it('is taken from the .skill zip, stored privately, and read back with its version', () => {
    expect(kbReady()).toBe(false);
    const out = installSkill(skillZip());
    expect(out).toEqual({ version: '48', count: 26 });
    expect(kbReady()).toBe(true);
    expect(kbStatus()).toMatchObject({ ready: true, version: '48', count: 26 });
    expect(kb()!.kb.length).toBe(26);
  });
  it('is never served to visitors as a platform file', () => {
    installSkill(skillZip());
    expect(platformFile('kb.jsonl')).toBeUndefined();
    expect(platformFile('data/kb.jsonl')).toBeUndefined();
  });
  it('refuses the platform zip (no kb.jsonl) and keeps nothing', () => {
    expect(() => installSkill(zipOf(FILES))).toThrow(/kb\.jsonl/);
    expect(kbReady()).toBe(false);
  });
  it('refuses a kb.jsonl that is not the platform (missing fields or too few sections)', () => {
    expect(() => installSkill(skillZip([{ g: 'x', t: 'y', id: 'z' }]))).toThrow(/g\/t\/id\/x|JSON/);
    expect(() => installSkill(skillZip(KB_ROWS.slice(0, 5)))).toThrow(/sections/);
  });
});
