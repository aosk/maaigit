import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/justice-zip-readers', MAAI_DATA_FILE: '/tmp/claude-0/justice-zip-readers/store.json' });
});
import { installSkill, installZip, readZip } from './files';

/** Where the platform's zip and the skill's zip are read differently, pinned side by side. */

type Entry = [name: string, content: string | Buffer, how?: 'packed' | 'stored' | 'broken'];

/** A small zip, written by hand. It may name a file twice, and a broken entry says it is packed but is not. */
function zipOf(entries: Entry[], listed = entries.length): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const [name, content, how = 'stored'] of entries) {
    const n = Buffer.from(name);
    const plain = Buffer.from(content);
    const data = how === 'packed' ? deflateRawSync(plain) : plain;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(how === 'stored' ? 0 : 8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(plain.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, n, data);
    directory.push(entry, n);
    at += 30 + n.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(listed, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

const NOT_PACKED = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const TOO_BIG = Buffer.alloc(5_000_001, 'a');
const ZIP_UNREADABLE = 'That zip file could not be read.';
const SKILL_UNREADABLE = 'That skill file could not be read.';

const PLATFORM: Entry[] = [
  ['index.html', '<title>Blue kettle</title><script>fetch("catalog.json")</script>'],
  ['thumb.png', 'x'],
  ...['catalog', 'journeys', 'design', ...Array.from({ length: 8 }, (_, i) => `io/${i}`)].map((n): Entry => [`${n}.json`, '{}']),
];
/** A knowledge base of made-up sections. */
const sections = (count: number) => Array.from({ length: count }, (_, i) => JSON.stringify({ g: 'lantern', t: `pebble ${i}`, id: `pebble-${i}`, x: `A pebble numbered ${i} sits by the lantern.` })).join('\n') + '\n';
const version = (n: number) => `الإصدار: ${n}\n`;
const stored = (name: string) => fs.readFileSync(`/tmp/claude-0/justice-zip-readers/platform/${name}`, 'utf8');

beforeEach(() => fs.rmSync('/tmp/claude-0/justice-zip-readers/platform', { recursive: true, force: true }));

describe('the two zips, read by one walker', () => {
  it('each says which file could not be read', () => {
    const cut = (entries: Entry[]) => zipOf(entries, entries.length + 1);
    expect(() => readZip(Buffer.from('made-up words'))).toThrow(ZIP_UNREADABLE);
    expect(() => readZip(cut(PLATFORM))).toThrow(ZIP_UNREADABLE);
    expect(() => installSkill(Buffer.from('made-up words'))).toThrow(SKILL_UNREADABLE);
    expect(() => installSkill(cut([['data/kb.jsonl', sections(21)]]))).toThrow(SKILL_UNREADABLE);
  });

  it('finds the skill under any folders, and a platform file under one at most', () => {
    expect(installSkill(zipOf([['one/two/three/VERSION.txt', version(7)], ['one/two/three/data/kb.jsonl', sections(21)]]))).toEqual({ version: '7', count: 21 });
    expect(installSkill(zipOf([['VERSION.txt', version(8)], ['data/kb.jsonl', sections(22)]]))).toEqual({ version: '8', count: 22 });
    expect([...readZip(zipOf([['one/two/index.html', 'x'], ['one/thumb.png', 'x'], ['design.json', '{}']])).keys()]).toEqual(['thumb.png', 'design.json']);
  });

  it('takes the knowledge base only from a data folder', () => {
    for (const name of ['kb.jsonl', 'one/kb.jsonl', 'mydata/kb.jsonl', 'data/kb.jsonl.txt']) {
      expect(() => installSkill(zipOf([[name, sections(21)]]))).toThrow('it has no data/kb.jsonl');
    }
  });

  it('keeps the first copy of a skill file, and the last copy of a platform file', () => {
    const twice = zipOf([['VERSION.txt', version(3)], ['data/kb.jsonl', sections(21)], ['copy/VERSION.txt', version(4)], ['copy/data/kb.jsonl', sections(25)]]);
    expect(installSkill(twice)).toEqual({ version: '3', count: 21 });
    expect(readZip(zipOf([['index.html', 'first'], ['copy/index.html', 'second']])).get('index.html')!.toString()).toBe('second');
    expect(readZip(zipOf([['copy/index.html', 'first'], ['index.html', 'second']])).get('index.html')!.toString()).toBe('second');
  });

  it('never unpacks a second copy of a skill file, but unpacks every copy of a platform file', () => {
    expect(installSkill(zipOf([['data/kb.jsonl', sections(21)], ['copy/data/kb.jsonl', NOT_PACKED, 'broken'], ['copy/VERSION.txt', version(5)], ['VERSION.txt', NOT_PACKED, 'broken']]))).toEqual({ version: '5', count: 21 });
    expect(() => installSkill(zipOf([['copy/data/kb.jsonl', NOT_PACKED, 'broken'], ['data/kb.jsonl', sections(21)]]))).toThrow(SKILL_UNREADABLE);
    expect(() => readZip(zipOf([['index.html', 'first'], ['copy/index.html', NOT_PACKED, 'broken']]))).toThrow(ZIP_UNREADABLE);
  });

  it('never unpacks a file neither zip asks for', () => {
    const other: Entry = ['notes/pebbles.txt', NOT_PACKED, 'broken'];
    expect(installSkill(zipOf([other, ['data/kb.jsonl', sections(21)]]))).toEqual({ version: '', count: 21 });
    expect([...readZip(zipOf([other, ['thumb.png', 'x']])).keys()]).toEqual(['thumb.png']);
  });

  it('leaves out what macOS adds beside the files', () => {
    expect(installSkill(zipOf([['__MACOSX/data/kb.jsonl', sections(30)], ['__MACOSX/VERSION.txt', version(1)], ['data/kb.jsonl', sections(21)], ['VERSION.txt', version(2)]]))).toEqual({ version: '2', count: 21 });
    expect(readZip(zipOf([['index.html', 'first'], ['__MACOSX/index.html', 'second']])).get('index.html')!.toString()).toBe('first');
  });

  it('stores the skill version as it came, or writes one when the zip has none', () => {
    installSkill(zipOf([['data/kb.jsonl', sections(21)], ['VERSION.txt', `${version(9)}pebbles: 21\n`]]));
    expect(stored('kb-version.txt')).toBe(`${version(9)}pebbles: 21\n`);
    expect(stored('kb.jsonl')).toBe(sections(21));
    installSkill(zipOf([['data/kb.jsonl', sections(21)]]));
    expect(stored('kb-version.txt')).toBe('الإصدار: \n');
  });

  it('calls a file too big when it is stored as it is, and unreadable when it unpacks past the limit', () => {
    const withThumb = (thumb: Entry): Entry[] => PLATFORM.map((e) => (e[0] === 'thumb.png' ? thumb : e));
    expect(() => installSkill(zipOf([['data/kb.jsonl', TOO_BIG]]))).toThrow('The knowledge base is too big.');
    expect(() => installSkill(zipOf([['data/kb.jsonl', TOO_BIG, 'packed']]))).toThrow(SKILL_UNREADABLE);
    expect(() => installZip(zipOf(withThumb(['thumb.png', TOO_BIG])))).toThrow('thumb.png is too big.');
    expect(() => installZip(zipOf(withThumb(['thumb.png', TOO_BIG, 'packed'])))).toThrow(ZIP_UNREADABLE);
    installZip(zipOf(withThumb(['thumb.png', 'x', 'packed'])));
    expect(stored('index.html')).toContain('Blue kettle');
  });
});
