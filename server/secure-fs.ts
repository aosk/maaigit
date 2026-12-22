import fs from 'node:fs';
import path from 'node:path';

/**
 * Writes a file only its owner can read, in one piece or not at all: the data store, the sign-in secret, the push keys, the
 * calendar link key. (Where file permissions mean nothing, such as Windows, this is harmless.)
 * Every file MAAI writes goes through here; a test checks that nothing else writes files.
 */
export function writePrivate(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Written beside the file, then moved into place: a crash half-way leaves the old file whole,
  // never a half-written one.
  const draft = `${file}.${process.pid}.tmp`;
  try {
    // Flushed to the disk before the move: after a power cut the file is the old one or the new one, never an empty one.
    const fd = fs.openSync(draft, 'w', 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(draft, file);
  } catch (error) {
    fs.rmSync(draft, { force: true });
    throw error;
  }
  try {
    fs.chmodSync(file, 0o600); // a file that already existed keeps its old permissions otherwise
  } catch {
    // not supported here; nothing to do
  }
}

/** Adds a line to a private file (only the server's user can read it), creating it and its folder if needed. */
export function appendPrivate(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, data, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
