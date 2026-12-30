import fs from 'node:fs';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The bot is one file (it updates itself by replacing it), so its pure checks cannot live in a module it imports.
// This runs just the block between the GUARDS markers.
const source = fs.readFileSync(new URL('../device-bot/bot.mjs', import.meta.url), 'utf8');
const block = /\/\/ GUARDS-START[^\n]*\n([\s\S]*?)\/\/ GUARDS-END/.exec(source)?.[1] ?? '';
const guards = vm.runInNewContext(`${block}\n({ OPENABLE, RUNNABLE, FAR_AWAY, isProgramPath, isPrivateHost, checkOpenUrl, isPhone, attachmentProblem, MAX_ATTACHMENT_BYTES, healthReport, createTyping, typingPlan });`, { URL, Date: { now: () => Date.now() } }) as {
  OPENABLE: RegExp;
  RUNNABLE: RegExp;
  FAR_AWAY: RegExp;
  isProgramPath: (file: string) => boolean;
  isPrivateHost: (host: string) => boolean;
  checkOpenUrl: (target: string) => string;
  isPhone: (phone: unknown) => boolean;
  attachmentProblem: (file: unknown, size: number, isAllowed: (file: string) => boolean) => string;
  MAX_ATTACHMENT_BYTES: number;
  createTyping: (io: Record<string, unknown>) => { start(t: string): Promise<void>; stop(t: string): Promise<string>; hold(t: string): boolean; set(t: string[]): Promise<void>; beat(): Promise<void> };
  typingPlan: (pace: string, length: number, between: (low: number, high: number) => number) => { wait: number; type: number };
  healthReport: (facts: Record<string, unknown>) => { state: string; items: { id: string; state: string; text: string; fix: string }[] };
};

describe('device bot: open a link', () => {
  it('opens ordinary public web addresses', () => {
    expect(guards.checkOpenUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(guards.checkOpenUrl('http://8.8.8.8/')).toBe('http://8.8.8.8/');
    expect(guards.checkOpenUrl('https://[2606:4700::1111]/')).toContain('2606:4700');
  });

  it('refuses other schemes', () => {
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com', 'data:text/html,x', 'smb://host/share', 'not a url', '']) {
      expect(() => guards.checkOpenUrl(bad), bad).toThrow();
    }
  });

  it('refuses this computer and its own network, however the address is written', () => {
    for (const bad of [
      'http://localhost:3000', 'http://LOCALHOST./', 'http://app.localhost/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/',
      'http://10.0.0.5/', 'http://192.168.1.1/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://169.254.169.254/latest', 'http://0.0.0.0/', 'http://100.64.0.1/',
      'http://[::1]/', 'http://[::]/', 'http://[fc00::1]/', 'http://[fd12:3456::1]/', 'http://[fe80::1]/', 'http://[febf::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:192.168.0.1]/',
      'http://router/', 'http://printer.local/', 'http://nas.lan/',
    ]) {
      expect(() => guards.checkOpenUrl(bad), bad).toThrow();
    }
    for (const fine of ['http://172.15.0.1/', 'http://172.32.0.1/', 'http://11.0.0.1/', 'http://192.169.0.1/', 'http://169.253.0.1/']) {
      expect(guards.checkOpenUrl(fine), fine).toBeTruthy();
    }
  });

  it('refuses links that hide their host behind a login part', () => {
    expect(() => guards.checkOpenUrl('https://bank.com@evil.example/')).toThrow();
  });
});

describe('device bot: reply number', () => {
  it('takes digits only, 7 to 15 of them', () => {
    for (const ok of ['1234567', '123456789012345']) expect(guards.isPhone(ok), ok).toBe(true);
    expect(guards.isPhone('966500000001')).toBe(true);
    for (const bad of ['123456', '1234567890123456', '+966500000001', '9665 0000', '966500000001@c.us', '12345678\n', 'abc', '', 966500000001, null, undefined]) {
      expect(guards.isPhone(bad), String(bad)).toBe(false);
    }
  });
});

describe('device bot: open a file', () => {
  it('refuses programs, scripts, program folders and macro-capable Office files', () => {
    for (const bad of [
      '/Users/a/Documents/Tool.app', '/Users/a/Documents/Tool.app/Contents/Info.plist', '/Users/a/Downloads/x.pkg', 'C:\\Users\\a\\Desktop\\setup.exe', '/home/a/run.sh', '/home/a/x.py',
      '/home/a/a.doc', '/home/a/a.xls', '/home/a/a.ppt', '/home/a/a.docm', '/home/a/a.xlsm', '/home/a/a.pptm', '/home/a/a.dotm', '/home/a/a.xlsb', '/home/a/a.XLSM',
      '/home/a/x.rb', '/home/a/x.pl', '/home/a/x.php', '/home/a/x.dll', '/home/a/x.dmg', '/home/a/x.chm', '/home/a/x.vbs', '/home/a/Thing.workflow',
    ]) {
      expect(guards.isProgramPath(bad), bad).toBe(true);
    }
  });

  it('lets documents, pictures and plain folders through', () => {
    for (const ok of ['/home/a/Documents/report.pdf', '/home/a/Documents/Reports', '/home/a/Desktop/photo.JPG', '/home/a/Documents/notes.docx', '/home/a/Documents/sheet.xlsx', '/home/a/Documents/deck.pptx']) {
      expect(guards.isProgramPath(ok), ok).toBe(false);
    }
    expect(guards.OPENABLE.test('a.docx')).toBe(true);
    for (const old of ['a.doc', 'a.xls', 'a.ppt', 'a.docm']) expect(guards.OPENABLE.test(old), old).toBe(false);
  });

  it('still refuses network and device paths', () => {
    for (const bad of ['\\\\server\\share\\a.pdf', '//server/share', '\\\\?\\C:\\a.pdf', '\\\\.\\COM1']) expect(guards.FAR_AWAY.test(bad), bad).toBe(true);
    expect(guards.FAR_AWAY.test('C:\\Users\\a\\a.pdf')).toBe(false);
  });
});

describe('device bot: a picture sent with a reply', () => {
  const yes = () => true;
  it('accepts a small jpg, jpeg, png or webp inside the allowed folders', () => {
    for (const ok of ['door.jpg', 'Pictures/door.JPEG', 'C:\\Users\\me\\Documents\\door.png', 'a/b.webp']) expect(guards.attachmentProblem(ok, 1000, yes), ok).toBe('');
    expect(guards.attachmentProblem('door.jpg', guards.MAX_ATTACHMENT_BYTES, yes)).toBe('');
  });

  it('refuses anything but pictures', () => {
    for (const bad of ['door.gif', 'door.pdf', 'door.exe', 'door.jpg.exe', 'door', 'door.svg', 'door.heic']) expect(guards.attachmentProblem(bad, 1000, yes), bad).not.toBe('');
  });

  it('refuses a file over 5 MB, an empty one, or a size that is not a number', () => {
    expect(guards.MAX_ATTACHMENT_BYTES).toBe(5 * 1024 * 1024);
    for (const size of [guards.MAX_ATTACHMENT_BYTES + 1, 0, -1, Number.NaN]) expect(guards.attachmentProblem('door.jpg', size, yes), String(size)).not.toBe('');
  });

  it('refuses paths that climb out, control characters, long or non-text values', () => {
    for (const bad of ['../door.jpg', 'a/../../door.jpg', 'a\\..\\door.png', 'a\nb.jpg', `${'a'.repeat(400)}.jpg`, '', null, undefined, 5, {}]) expect(guards.attachmentProblem(bad, 1000, yes), String(bad)).not.toBe('');
  });

  it('refuses a file the folder check does not allow (a symlink that leads outside is judged by its real path)', () => {
    expect(guards.attachmentProblem('/etc/door.jpg', 1000, (file) => file.startsWith('/home/me/Documents'))).toMatch(/outside/);
    expect(guards.attachmentProblem('/home/me/Documents/door.jpg', 1000, (file) => file.startsWith('/home/me/Documents'))).toBe('');
  });
});

describe('device bot: health check', () => {
  const now = 1_800_000_000_000;
  const fine = {
    now, startedAt: now - 3_600_000, version: 'v2', latest: 'v2', wa: 'ready', waState: 'CONNECTED', maaiMs: 300, maaiError: '', commandsAt: now - 20_000,
    queue: 0, contactsAt: now - 600_000, contacts: 120, voice: 'ready', voiceDetail: '', budgetPaused: false, freeGb: 40, grokKey: false, grok: '',
  };
  const check = (change: Record<string, unknown> = {}) => guards.healthReport({ ...fine, ...change });
  const of = (id: string, change: Record<string, unknown>) => check(change).items.find((x) => x.id === id)?.state;

  it('says all is well when it is, an unused optional part included', () => {
    expect(check().state).toBe('good');
    expect(of('grok', {})).toBe('off');
  });

  it('finds each problem, says what to do, and the worst one decides', () => {
    // WhatsApp looks ready but does not answer: the case the status row alone cannot see.
    expect(of('wa', { waState: '' })).toBe('bad');
    expect(of('wa', { wa: 'link' })).toBe('bad');
    expect(of('wa', { wa: 'starting' })).toBe('warn');
    expect(of('maai', { maaiError: 'timeout' })).toBe('bad');
    expect(of('commands', { commandsAt: now - 10 * 60_000 })).toBe('bad');
    expect(of('commands', { commandsAt: 0, startedAt: now - 30_000 })).toBe('warn');
    expect(of('queue', { queue: 2 })).toBe('warn');
    expect(of('contacts', { contactsAt: 0 })).toBe('warn');
    expect(of('version', { latest: 'v3' })).toBe('warn');
    expect(of('disk', { freeGb: 0.1 })).toBe('bad');
    expect(of('disk', { freeGb: null })).toBeUndefined();
    const both = check({ queue: 1, waState: 'TIMEOUT' });
    expect(both.state).toBe('bad');
    for (const item of both.items) if (item.state === 'bad' || item.state === 'warn') expect(item.fix).not.toBe('');
  });
});

describe('device bot: "typing…"', () => {
  afterEach(() => vi.useRealTimers());
  const make = (fail = false) => {
    const said: string[] = [];
    const typing = guards.createTyping({
      composing: async (t: string) => { if (fail) throw new Error('no chat'); said.push(`typing ${t}`); },
      paused: async (t: string) => void said.push(`stop ${t}`),
      online: async (on: boolean) => void said.push(on ? 'online' : 'offline'),
      why: (e: Error) => e.message,
    });
    return { said, typing };
  };

  it('goes online first, keeps saying it from the message until the reply, then goes offline', async () => {
    vi.useFakeTimers();
    const { said, typing } = make();
    await typing.set(['a']);
    expect(said).toEqual(['online', 'typing a']);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(8000);
      await typing.beat();
      await typing.set(['a']);
    }
    expect(said.filter((x) => x === 'typing a')).toHaveLength(6);
    // The reply is ready: it stays while the reply goes out, though the server no longer lists the chat.
    expect(typing.hold('a')).toBe(true);
    await typing.set([]);
    expect(said).not.toContain('stop a');
    expect(await typing.stop('a')).toBe('typing shown for 40 s');
    expect(said.slice(-2)).toEqual(['stop a', 'offline']);
  });

  it('stops when no reply is coming after all, stays online for another chat, and never runs for ever', async () => {
    vi.useFakeTimers();
    const { said, typing } = make();
    await typing.set(['a', 'b']);
    await typing.set(['b']);
    expect(said).toContain('stop a');
    expect(said).not.toContain('offline');
    vi.advanceTimersByTime(6 * 60_000);
    await typing.beat();
    expect(said.slice(-2)).toEqual(['stop b', 'offline']);
  });

  it('says why it could not be shown, and never throws', async () => {
    const { typing } = make(true);
    await typing.start('a');
    expect(typing.hold('a')).toBe(false);
    expect(await typing.stop('a')).toBe('typing not shown: no chat');
    expect(await typing.stop('a')).toBe('');
  });
});

describe('device bot: how long a message is typed', () => {
  const low = (a: number) => a;
  const high = (_a: number, b: number) => b;

  it('types every kind of message, longer for a longer text, within limits', () => {
    // MAAI's own replies and reminders: a pause as if reading, then two to fourteen seconds of typing.
    expect(guards.typingPlan('normal', 5, low)).toEqual({ wait: 1500, type: 2000 });
    expect(guards.typingPlan('normal', 40, low)).toEqual({ wait: 1500, type: 5600 });
    expect(guards.typingPlan('normal', 40, high)).toEqual({ wait: 6000, type: 10_000 });
    expect(guards.typingPlan('normal', 900, high).type).toBe(14_000);
    // A reply the user approved in the app is typed too, only sooner (it used to go with no typing at all).
    expect(guards.typingPlan('prompt', 40, low)).toEqual({ wait: 400, type: 3600 });
    expect(guards.typingPlan('prompt', 900, high)).toEqual({ wait: 1200, type: 7000 });
    expect(guards.typingPlan('prompt', 1, low).type).toBe(1500);
    // A sign-in code someone is waiting for: three seconds at most.
    expect(guards.typingPlan('quick', 200, high)).toEqual({ wait: 1500, type: 3000 });
    // An unknown pace is the careful one.
    expect(guards.typingPlan('other', 40, low)).toEqual(guards.typingPlan('normal', 40, low));
  });

  it('sends nothing to a person without typing first', () => {
    // Every send to a chat in the script comes after typeLikeAPerson, except the file sent to the user's own chat.
    const sends = [...source.matchAll(/wa\.sendMessage\(([^,)]+)/g)].map((m) => m[1].trim());
    expect(sends.sort()).toEqual(['me', 'msg.from', 'target', 'target', 'target']);
    const typed = [...source.matchAll(/await typeLikeAPerson\(([^,)]+)/g)].map((m) => m[1].trim());
    expect(typed.sort()).toEqual(['msg.from', 'target', 'target']);
    expect(source).not.toMatch(/if \(c\.automatic\) await typeLikeAPerson/);
  });
});
