import { describe, expect, it } from 'vitest';
import { safeToUpdate, versionOf, type Now } from './update';

const page = (js: string, css = 'index-B.css') => `<script src="/boot.js"></script><link rel="stylesheet" crossorigin href="/assets/${css}"><script type="module" crossorigin src="/assets/${js}"></script>`;
const quiet: Now = { typed: false, viewOpen: false, sending: false, speaking: false, sinceActionMs: Infinity };

describe('updating an open app', () => {
  it('tells versions apart by the files the page loads, whatever their order', () => {
    expect(versionOf(page('index-A.js'))).toBe('/assets/index-A.js /assets/index-B.css');
    expect(versionOf(page('index-A.js'))).not.toBe(versionOf(page('index-C.js')));
    expect(versionOf(page('index-A.js'))).not.toBe(versionOf(page('index-A.js', 'index-D.css')));
    expect(versionOf('<script type="module" src="/src/main.tsx"></script>')).toBe('');
  });
  it('waits while anything on the screen would be lost', () => {
    expect(safeToUpdate(quiet)).toBe(true);
    for (const busy of [{ typed: true }, { viewOpen: true }, { sending: true }, { speaking: true }, { sinceActionMs: 60_000 }]) expect(safeToUpdate({ ...quiet, ...busy })).toBe(false);
  });
});
