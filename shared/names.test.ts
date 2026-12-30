import { describe, expect, it } from 'vitest';
import { heardIn, nameHit, nameWords, sameWord } from './names';

const same = (a: string, b: string) => {
  const [x] = nameWords(a);
  const [y] = nameWords(b);
  return sameWord(x, y);
};

describe('names in Arabic and Latin letters', () => {
  it('reads the two spellings of a name as one', () => {
    const pairs: [string, string][] = [
      ['محمد', 'Mohammed'], ['محمد', 'Muhammad'], ['أحمد', 'Ahmed'], ['علي', 'Ali'], ['عمر', 'Omar'], ['خالد', 'Khalid'], ['خالد', 'Khaled'],
      ['سارة', 'Sarah'], ['سارة', 'Sara'], ['نورة', 'Noura'], ['فهد', 'Fahad'], ['صالح', 'Saleh'], ['يوسف', 'Yousef'], ['وليد', 'Waleed'],
      ['عبدالله', 'Abdullah'], ['عبدالرحمن', 'Abdulrahman'], ['عبدالعزيز', 'Abdulaziz'], ['إبراهيم', 'Ibrahim'], ['عثمان', 'Othman'], ['شهد', 'Shahad'],
      ['غادة', 'Ghada'], ['ريم', 'Reem'], ['القحطاني', 'Alqahtani'], ['القحطاني', 'Algahtani'], ['الشهري', 'Alshehri'], ['العتيبي', 'Alotaibi'],
      ['الغامدي', 'Alghamdi'], ['الدوسري', 'Aldossari'], ['الزهراني', 'Alzahrani'], ['المطيري', 'Almutairi'], ['جاسم', 'Jasim'], ['العنود', 'Alanoud'],
    ];
    for (const [ar, en] of pairs) expect(same(ar, en), `${ar} = ${en}`).toBe(true);
  });

  it('keeps different names apart', () => {
    const pairs: [string, string][] = [['خالد', 'Khalil'], ['سارة', 'Samar'], ['أحمد', 'Hamad'], ['نورة', 'Nasser']];
    for (const [ar, en] of pairs) expect(nameHit(ar, en).all, `${ar} ≠ ${en}`).toBe(false);
    // Sound alone cannot tell some names apart, so one word is a match to ask about, never one to act on.
    expect(nameHit('محمد', 'Mahmoud Almithal')).toEqual({ hits: 1, all: true, strong: false });
    expect(nameHit('خلود', 'Khalid Almithal')).toEqual({ hits: 1, all: true, strong: false });
    expect(nameHit('علي', 'Alia Almithal')).toEqual({ hits: 1, all: true, strong: false });
    // A translation is not a spelling: nothing is guessed.
    expect(nameHit('التراخيص', 'Licences').hits).toBe(0);
  });

  it('finds a typed name inside a longer stored one, whatever the script', () => {
    expect(nameHit('خالد المثال', 'Khalid Almithal ORG')).toEqual({ hits: 2, all: true, strong: true });
    expect(nameHit('Khalid Almithal', 'خالد بن فهد المثال')).toEqual({ hits: 2, all: true, strong: true });
    expect(nameHit('عبد الرحمن المثال', 'Abdul Rahman Al-Mithal')).toMatchObject({ all: true, strong: true });
    // One short word is a match, but too little to act on without asking.
    expect(nameHit('دانة', 'Dana Almithal')).toEqual({ hits: 1, all: true, strong: false });
    expect(nameHit('خالد سالم', 'Khalid Almithal')).toMatchObject({ hits: 1, all: false });
    expect(nameHit('', 'Khalid')).toEqual({ hits: 0, all: false, strong: false });
  });

  it('even reads spelling variants within one script', () => {
    expect(nameHit('احمد', 'أحمد المثال').all).toBe(true);
    expect(nameHit('ساره', 'سارة').all).toBe(true);
    expect(nameHit('Mohamed', 'Muhammad Almithal').all).toBe(true);
  });

  it('keeps each word as it was written beside the form it compares', () => {
    expect(nameWords('أحمد بن عبد الرحمن Al-Mithal').map((w) => [w.raw, w.text])).toEqual([['أحمد', 'احمد'], ['عبد الرحمن', 'عبدالرحمن'], ['Mithal', 'mithal']]);
    expect(nameWords(' ،. ')).toEqual([]);
  });

  it('hears a stored name inside a whole message', () => {
    expect(heardIn('سوّ متابعة مع خالد المثال عن التقرير يوم الأحد', 'Khalid Almithal ORG')).toMatchObject({ hits: 2, strong: true });
    expect(heardIn('ذكّر خالد بالتقرير', 'Khalid Almithal')).toMatchObject({ hits: 1, strong: false });
    expect(heardIn('ذكّر دانة بالتقرير', 'Dana Almithal')).toMatchObject({ hits: 1, strong: false });
    expect(heardIn('كيف جدولي اليوم؟', 'Khalid Almithal').hits).toBe(0);
    // A particle joined to the name, as Arabic writes it.
    for (const said of ['جهّز لخالد المثال المتابعات', 'أرسل لـخالد المثال', 'اجتمعت بخالد المثال', 'خالد وللمثال', 'ولخالد المثال متابعة', 'المتابعة لخالد والمثال']) {
      expect(heardIn(said, 'Khalid Almithal ORG'), said).toMatchObject({ hits: 2, strong: true });
    }
    expect(heardIn('جهّز لدانة المثال', 'Dana Almithal')).toMatchObject({ hits: 2, strong: true });
  });
});
