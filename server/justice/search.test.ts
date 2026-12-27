import { describe, expect, it } from 'vitest';
import { nrm, pick, sectionLink, toks, type Section } from './search';

const sec = (g: string, t: string, id: string, x: string, ov?: number): Section => ({ g, t, id, x, ...(ov ? { ov } : {}), nt: nrm(t), nb: nrm(x) });

const KB: Section[] = [
  sec('نظرة عامة', 'فئات المنصة', 'home', 'المنصة فيها خمسة أقسام: الإستراتيجية والمنصات والرحلات والخدمات والمؤشرات.', 1),
  sec('شرح الخدمات', 'حجز موعد في المجلس الأعلى للقضاء', 'svc-mawid', 'لحجز موعد في المجلس الأعلى للقضاء افتح الخدمة واختر الوقت وأكد الحجز.'),
  sec('المنصات والمحافظ', 'محفظة ديوان المظالم', 'wallet-diwan', 'ديوان المظالم هو القضاء الإداري وينظر الدعاوى الإدارية والتظلمات.'),
  sec('شرح الخدمات', 'إصدار وكالة إلكترونية', 'svc-wakala', 'لإصدار وكالة إلكترونية حدد الموكل والوكيل والبنود ثم أصدرها.'),
  sec('المؤشرات والإنجاز', 'مؤشر زمن التقاضي', 'kpi-time', 'مؤشر زمن التقاضي يقيس متوسط مدة القضية من القيد إلى الحكم.'),
  sec('رحلات المستفيد', 'رحلة رفع دعوى', 'journey-case', 'رحلة رفع دعوى تبدأ بصحيفة الدعوى ثم القيد ثم الجلسات.'),
  sec('الإستراتيجية', 'الإستراتيجية', 'strategy', 'إستراتيجية تطوير المرفق العدلي ومستهدفاتها.'),
  sec('معمل الإستراتيجية', 'قدرة مشتركة', 'lab-cap', 'قدرة مشتركة بين القطاعات يمكن تعميمها.'),
];

describe('the knowledge-base search (TS port)', () => {
  it('normalizes Arabic (tashkeel, hamza, ة, ى) and strips attached prefixes in tokens', () => {
    expect(nrm('المَجْلِسُ الأعْلى')).toBe('المجلس الاعلي');
    expect(toks('والديوان')).toContain('ديوان');
  });

  it('finds the right section for a clear question, overview always first', () => {
    const out = pick(KB, 'كيف أحجز موعد في المجلس الأعلى للقضاء؟');
    expect(out[0].id).toBe('home'); // overview seeded first
    expect(out.slice(1).map((k) => k.id)).toContain('svc-mawid');
  });

  it('pulls synonyms: «الديوان» reaches ديوان المظالم, «توكيل» reaches الوكالة', () => {
    expect(pick(KB, 'وش هو الديوان؟').map((k) => k.id)).toContain('wallet-diwan');
    expect(pick(KB, 'كيف أسوي توكيل؟').map((k) => k.id)).toContain('svc-wakala');
  });

  it('falls back to a spread of sections for an empty or generic question', () => {
    const out = pick(KB, 'المنصة');
    expect(out[0].id).toBe('home');
    expect(out.length).toBeGreaterThan(1); // the fallback spread, not a keyword hit
  });

  it('builds the section link from BASE_URL and the id', () => {
    expect(sectionLink({ id: 'svc-mawid' })).toMatch(/\/justice\/#svc-mawid$/);
  });
});
