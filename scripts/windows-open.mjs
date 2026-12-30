// Run on Windows (see .github/workflows/windows.yml): the bot's own code that opens a window, sees it and puts it in
// front, against a full-screen window like the panel. It stops with an error when a window did not show or stayed behind.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const source = fs.readFileSync(new URL('../device-bot/bot.mjs', import.meta.url), 'utf8');
const block = /\/\* WINDOWS-START[^\n]*\n([\s\S]*?)\/\* WINDOWS-END \*\//.exec(source)?.[1] ?? '';
const { startSeen, runTool } = new Function('spawn', 'path', `${block}\nreturn { startSeen, runTool };`)(spawn, path);
setTimeout(() => {
  console.log('FAIL: still running after two minutes');
  process.exit(1);
}, 120_000);
const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((f) => fs.existsSync(f));
const profile = path.join(os.tmpdir(), 'panel profile');
const launch = (args) => new Promise((r) => spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...args], { detached: true, stdio: 'ignore' }).once('spawn', r));
const front = () => new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Namespace M -Name F -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long p); [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);'; $s = New-Object Text.StringBuilder 300; [void][M.F]::GetWindowText([M.F]::GetAncestor([M.F]::WindowFromPoint((300 -shl 32) -bor 400), 2), $s, 300); $s.ToString()`], { timeout: 20_000 }, (e, out) => r(String(out).trim() || String(e ?? ''))));
const page = (title) => {
  const file = path.join(os.tmpdir(), `${title}.html`);
  fs.writeFileSync(file, `<title>${title}</title>${title}`);
  return `file:///${file.replace(/\\/g, '/')}`;
};
let failed = false;
// The first use of PowerShell on a fresh machine is slow, and is not what is tried here.
await runTool('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -TypeDefinition "public class Warm {}"']);
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);
  failed ||= !ok;
};

await launch([`--app=${page('PANEL')}`, '--start-fullscreen']);
await new Promise((r) => setTimeout(r, 6000));
console.log('in front before:', await front());
const browser = path.basename(chrome, '.exe');
let from = Date.now();
let seen = await startSeen(browser, () => launch(['--new-window', page('SONG')]));
let top = await front();
check('a page', seen === 'shown' && top.includes('SONG'), `${seen}, in front: ${top}, ${Date.now() - from} ms`);
from = Date.now();
seen = await startSeen('notepad', () => runTool('cmd.exe', ['/d', '/c', 'start', '', 'notepad']), true);
check('a program', seen === 'shown', `${seen}, ${Date.now() - from} ms`);
seen = await startSeen('notepad', async () => {});
check('nothing opened', seen === 'none', seen);
check('a volume key', await runTool('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$k = New-Object -ComObject WScript.Shell; 1..2 | ForEach-Object { $k.SendKeys([char]174) }']), 'pressed');
const KILL = 'taskkill.exe';
check('closing politely', await runTool(KILL, ['/IM', 'notepad.exe']), 'asked');
await runTool(KILL, ['/F', '/IM', `${browser}.exe`]);
process.exit(failed ? 1 : 0);
