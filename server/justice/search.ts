import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Picks the few platform sections that answer a question, so the assistant reads only those, not the whole platform.
 * A faithful port of the skill's `scripts/search.py`: same normalization, tokens, synonyms and scoring, so it returns
 * the same sections. The knowledge base (`kb.jsonl`) is platform content: it lives on the private disk, never in git,
 * and is installed with the platform. When it is not there, retrieval is simply off and the page's own content is used.
 */

export interface Section {
  g: string;
  t: string;
  id: string;
  x: string;
  ov?: number;
  nt: string;
  nb: string;
}

const BASE_URL = (process.env.JUSTICE_BASE_URL?.trim() || 'https://maaigit.onrender.com/justice/').replace(/#?$/, '');

const STOP = new Set(
  'في من على الى عن مع هل ما ماذا كيف متى اين هي هو هذا هذه ذلك التي الذي او ثم ان كان يكون لي لك لنا كل بين عند قد لا نعم كم اي وما وهل اشرح اذكر عرف وش ايش ابي ابغى عطني لو سمحت خطوه بخطوه لخص ملخص تلخيص باختصار عامه نظره وين ليش اسوي اقدر ممكن يمدي عني شخص ودي ابغي'.split(
    ' ',
  ),
);
const GENERIC = new Set(['منصه', 'موقع', 'صفحه', 'محتوي']);

// Words that mean the same thing in a question: any one of a group pulls in the others at a lower weight.
const SYN: readonly (readonly string[])[] = [
  ['ديوان المظالم', 'الديوان', 'القضاء الاداري', 'المحكمه الاداريه', 'اداريه'],
  ['النيابه العامه', 'النيابه', 'الادعاء العام'],
  ['نزاهه', 'مكافحه الفساد', 'هيئه الرقابه', 'فساد'],
  ['المجلس الاعلي للقضاء', 'مجلس القضاء', 'التفتيش القضائي'],
  ['وكاله', 'توكيل', 'اوكل', 'وكيل', 'تفويض'],
  ['فسخ', 'الغاء', 'ابطال'],
  ['التحقق', 'تحقق', 'اتاكد', 'صحه', 'التاكد'],
  ['شكوي', 'اشتكي', 'اشكي'],
  ['بلاغ', 'ابلغ', 'تبليغ عن'],
  ['موعد', 'حجز', 'مواعيد', 'زياره', 'مقابله'],
  ['تنفيذ', 'انفاذ', 'سند تنفيذي'],
  ['صلح', 'تراضي', 'اتصالح', 'مصالحه', 'تسويه', 'الوسائل البديله'],
  ['تركه', 'تركات', 'ميراث', 'ورثه', 'ارث', 'حصر الورثه'],
  ['دعوي', 'قضيه', 'صحيفه الدعوي', 'ارفع دعوي'],
  ['استئناف', 'اعتراض', 'التماس', 'نقض'],
  ['محامي', 'محامين', 'محاماه', 'رخصه المحاماه'],
  ['تدريب', 'تاهيل', 'دورات', 'دوره', 'مركز التدريب العدلي'],
  ['مؤشر', 'مؤشرات', 'قياس', 'يقاس', 'انجاز'],
  ['تكامل', 'تكاملات', 'ربط', 'خدمات الربط'],
  ['جلسه', 'جلسات', 'حضور الجلسه'],
  ['معامله', 'معاملات', 'استعلام', 'متابعه'],
  ['منع السفر', 'المنع من السفر', 'منع من السفر'],
  ['شهود', 'شاهد', 'المبلغين', 'حمايه'],
  ['طلاق', 'خلع', 'حضانه', 'نفقه', 'زواج', 'الاسره', 'احوال شخصيه'],
  ['عقار', 'صك', 'افراغ', 'عقاري'],
  ['سداد', 'سددت', 'دفع', 'دفعت'],
];
const LAB = ['معمل', 'تعميم', 'تعمم', 'قدره', 'قدرات', 'القطاعات', 'تتقاطع', 'نموذج'];

export function nrm(s: string): string {
  let out = (s || '').toLowerCase();
  out = out.replace(/[\u064B-\u0652\u0640]/g, '');
  out = out.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  return out.replace(/[^\u0621-\u064A0-9a-z]+/g, ' ').trim();
}

export function toks(q: string): string[] {
  const out: string[] = [];
  for (const raw of nrm(q).split(' ')) {
    if (!raw || STOP.has(raw)) continue;
    let w = raw.replace(/^(?:وال|بال|كال|فال|لل|ال)(?=.{3})/, '');
    w = w.replace(/^[وبلف](?=.{4})/, '');
    if (w.length < 2 || STOP.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

function expand(q: string, tk: string[]): string[] {
  const nq = ' ' + nrm(q) + ' ';
  const out: string[] = [];
  for (const g of SYN) {
    if (g.some((t) => nq.includes(t))) {
      for (const t of g) for (const w of toks(t)) if (!tk.includes(w) && !out.includes(w)) out.push(w);
    }
  }
  return out;
}

/** Non-overlapping count of `n` in `h`, like Python's str.count. */
function count(h: string, n: string): number {
  if (!n) return 0;
  let c = 0;
  let i = h.indexOf(n);
  while (i !== -1) {
    c += 1;
    i = h.indexOf(n, i + n.length);
  }
  return c;
}

/** The sections that answer `q` (with the previous question for a follow-up), most relevant first. */
export function pick(kb: Section[], q: string, prev = '', maxChars = 17_000, maxN = 15): Section[] {
  const tk = toks(q);
  const tp = prev ? toks(prev).filter((w) => !tk.includes(w)) : [];
  const tx = expand(q, tk);
  const nq = nrm(q);
  const lab = LAB.some((w) => nq.includes(w));

  const df = new Map<string, number>();
  const idf = (w: string): number => {
    let v = df.get(w);
    if (v === undefined) {
      const n = kb.reduce((s, k) => s + (k.nt.includes(w) || k.nb.includes(w) ? 1 : 0), 0);
      v = n ? Math.log(1 + kb.length / n) : 0;
      df.set(w, v);
    }
    return v;
  };

  const scored: [number, number][] = [];
  for (let i = 0; i < kb.length; i += 1) {
    const k = kb[i];
    let s = 0;
    for (const [ws, f] of [
      [tk, 1.0],
      [tx, 0.6],
      [tp, 0.35],
    ] as const) {
      for (const w of ws) {
        const v = idf(w);
        if (!v) continue;
        const c = Math.min(count(k.nb, w), 3) + (k.nt.includes(w) ? 3 : 0);
        s += v * c * f;
      }
    }
    for (let a = 0; a < tk.length - 1; a += 1) {
      const w1 = tk[a];
      const w2 = tk[a + 1];
      const v = (idf(w1) + idf(w2)) / 2;
      if (!v) continue;
      for (const [field, bonus] of [
        ['nt', 8],
        ['nb', 2],
      ] as const) {
        const hay = k[field];
        const p1 = hay.indexOf(w1);
        if (p1 > -1) {
          const p2 = hay.indexOf(w2, p1 + w1.length);
          if (p2 > -1 && p2 - p1 - w1.length <= 4) s += v * bonus;
        }
      }
    }
    let score = s;
    if (k.g === 'معمل الإستراتيجية' && !lab) score *= 0.7; // the lab compares services; a how-to question wants the service itself
    if (score > 0) scored.push([score / (1 + Math.log(1 + k.x.length / 1500)), i]);
  }
  scored.sort((a, b) => b[0] - a[0]);

  const ov = kb.filter((k) => k.ov);
  const out: Section[] = ov.slice(0, 1);
  let n = out.reduce((sum, k) => sum + k.x.length, 0);
  let top = scored.length ? scored[0][0] : 0;
  if (![...tk, ...tx].some((w) => !GENERIC.has(w))) top = 0;
  if (!top) {
    out.push(...kb.filter((k) => k.t === 'نظرة عامة على التكاملات').slice(0, 1));
    for (const g of ['الإستراتيجية', 'رحلات المستفيد', 'المؤشرات والإنجاز', 'معمل الإستراتيجية']) {
      const f = kb.filter((k) => k.g === g);
      if (f.length) out.push(f[0]);
    }
    return out;
  }
  for (const [sc, i] of scored) {
    if (out.length >= maxN) break;
    const k = kb[i];
    if (k.ov) continue;
    if (sc < top * 0.22 && out.length > 4) break;
    if (n + k.x.length > maxChars) continue;
    out.push(k);
    n += k.x.length;
  }
  return out;
}

/** The link the platform shows for a section. */
export const sectionLink = (k: Pick<Section, 'id'>): string => `${BASE_URL}#${k.id}`;

// ---------- Loading the knowledge base from the private disk ----------

const KB_FILE = path.join(config.dataDir, 'platform', 'kb.jsonl');
const VERSION_FILE = path.join(config.dataDir, 'platform', 'kb-version.txt');

let cache: { kb: Section[]; version: string } | null = null;
let loadedFrom = '';

/** Reads and parses the knowledge base, caching by the file's mtime+size so a reinstall is picked up. */
export function kb(): { kb: Section[]; version: string } | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(KB_FILE);
  } catch {
    cache = null;
    loadedFrom = '';
    return null;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (cache && loadedFrom === key) return cache;
  try {
    const rows: Section[] = [];
    for (const line of fs.readFileSync(KB_FILE, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const k = JSON.parse(line) as Section;
      if (typeof k.g !== 'string' || typeof k.t !== 'string' || typeof k.id !== 'string' || typeof k.x !== 'string') continue;
      rows.push({ ...k, nt: nrm(k.t), nb: nrm(k.x) });
    }
    if (!rows.length) {
      cache = null;
      loadedFrom = '';
      return null;
    }
    let version = '';
    try {
      version = (/الإصدار:\s*(\d+)/.exec(fs.readFileSync(VERSION_FILE, 'utf8'))?.[1] ?? '').trim();
    } catch {
      version = '';
    }
    cache = { kb: rows, version };
    loadedFrom = key;
    return cache;
  } catch (error) {
    console.error('Platform knowledge base could not be read:', (error as Error).message);
    cache = null;
    loadedFrom = '';
    return null;
  }
}

/** Whether server-side retrieval is available (the knowledge base is installed). */
export const kbReady = (): boolean => kb() !== null;

/** For the admin page: whether the knowledge base is installed, its version and how many sections it holds. */
export function kbStatus(): { ready: boolean; version?: string; count?: number; uploadedAt?: string } {
  const data = kb();
  if (!data) return { ready: false };
  let uploadedAt: string | undefined;
  try {
    uploadedAt = fs.statSync(KB_FILE).mtime.toISOString();
  } catch {
    uploadedAt = undefined;
  }
  return { ready: true, version: data.version || undefined, count: data.kb.length, ...(uploadedAt ? { uploadedAt } : {}) };
}
