/**
 * The same name written in Arabic and in Latin letters, made comparable: «القحطاني» and "Algahtani", «محمد» and
 * "Mohammed". Each word is reduced to the consonants both spellings keep (vowels, «ال» and "Al", doubled letters
 * and a closing h are not reliable), and a letter that is written several ways ("g" for ق, ج or غ) stands for all
 * of them. Nothing here guesses a translation: «التراخيص» is not "Licences".
 */

/** What each Arabic consonant may be in Latin letters, as one letter per sound. */
const ARABIC: Record<string, string> = {
  ب: 'b', پ: 'b', ت: 't', ط: 't', ث: 'ts', ج: 'j', چ: 'S', ح: 'h', ه: 'h', خ: 'x', د: 'd', ض: 'd', ذ: 'dz', ظ: 'zd',
  ر: 'r', ز: 'z', س: 's', ص: 's', ش: 'S', غ: 'G', ف: 'f', ڤ: 'f', ق: 'q', ك: 'k', گ: 'qG', ل: 'l', م: 'm', ن: 'n',
};
/** Arabic letters that open a word with a vowel sound (Ahmed, Omar, Ibrahim). */
const OPENS_WITH_VOWEL = /^[اعء]/;

const LATIN_PAIRS: Record<string, string> = { sh: 'S', ch: 'S', kh: 'x', gh: 'G', th: 'tszd', dh: 'dz', ph: 'f' };
const LATIN: Record<string, string> = {
  b: 'b', p: 'b', t: 't', j: 'j', g: 'qjG', h: 'h', d: 'd', r: 'r', z: 'zd', s: 's', c: 'ks', k: 'kq', q: 'q', f: 'f', v: 'f', l: 'l', m: 'm', n: 'n', x: 'ks',
};

/** Words that join a name and carry nothing by themselves. */
const PARTICLES = new Set(['al', 'el', 'bin', 'ibn', 'bint', 'ال', 'بن', 'ابن', 'بنت']);

/** Lower case, with the Arabic forms that vary evened out and marks removed. */
export const plainName = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u064B-\u0655\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[ؤئ]/g, 'ء')
    .replace(/ة/g, 'ه');

export interface NameWord {
  /** The word exactly as it was written. */
  raw: string;
  /** The word evened out, to compare. */
  text: string;
  /** Its sounds in order; each entry lists the letters that sound may be. */
  key: string[];
}

const isArabic = (word: string) => /[\u0600-\u06FF]/.test(word);

function arabicKey(word: string): string[] {
  const bare = word.startsWith('ال') && word.length >= 5 ? word.slice(2) : word;
  const key = OPENS_WITH_VOWEL.test(bare) ? ['A'] : [];
  for (const letter of bare) if (ARABIC[letter]) key.push(ARABIC[letter]);
  return key;
}

function latinKey(word: string): string[] {
  const bare = /^(al|el)[a-z]{3,}$/.test(word) ? word.slice(2) : word;
  const key = /^[aeiou]/.test(bare) ? ['A'] : [];
  for (let i = 0; i < bare.length; i++) {
    const pair = LATIN_PAIRS[bare.slice(i, i + 2)];
    if (pair) {
      key.push(pair);
      i++;
    } else if (LATIN[bare[i]]) key.push(LATIN[bare[i]]);
  }
  return key;
}

/** Doubled sounds count once, and a closing h is dropped: both are written in one spelling and not the other. */
function tidy(key: string[]): string[] {
  const out = key.filter((sound, i) => i === 0 || sound !== key[i - 1]);
  if (out.length > 1 && out[out.length - 1] === 'h') out.pop();
  return out;
}

/** The words of a name. «عبد الرحمن» and "Abdul Rahman" are one word each, as they are one name. */
export function nameWords(text: string): NameWord[] {
  const words = text
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .map((raw) => ({ raw, text: plainName(raw).replace(/[^\p{L}\p{N}]/gu, '') }))
    .filter((w) => w.text);
  const joined: { raw: string; text: string }[] = [];
  for (let i = 0; i < words.length; i++) {
    const next = /^(عبد|abd|abdul|abdel|abdal)$/.test(words[i].text) ? words[i + 1] : undefined;
    if (next) i++;
    joined.push(next ? { raw: `${words[i - 1].raw} ${next.raw}`, text: words[i - 1].text + next.text } : words[i]);
  }
  return joined.filter((w) => !PARTICLES.has(w.text)).map((w) => ({ ...w, key: tidy(isArabic(w.text) ? arabicKey(w.text) : latinKey(w.text)) }));
}

const sameKey = (a: string[], b: string[]) => a.length === b.length && a.every((sound, i) => [...sound].some((letter) => b[i].includes(letter)));

/** Two words are the same name when they are written alike, or sound alike with at least two sounds to go by. */
export const sameWord = (a: NameWord, b: NameWord) => a.text === b.text || (a.key.length >= 2 && sameKey(a.key, b.key));

export interface NameHit {
  /** How many of the wanted words are in the name. */
  hits: number;
  /** Every wanted word is in the name (and there is at least one). */
  all: boolean;
  /** Enough to go by without asking: two words agree. One word alone can be another name («محمد» and "Mahmoud" sound alike). */
  strong: boolean;
}

/** How far the words someone typed are found in a stored name; extra words in the name (an organisation after it) do not count against it. */
export function nameHit(wanted: string, name: string): NameHit {
  const asked = nameWords(wanted);
  const stored = nameWords(name);
  const used = new Set<number>();
  let hits = 0;
  for (const word of asked) {
    const at = stored.findIndex((s, i) => !used.has(i) && sameWord(word, s));
    if (at < 0) continue;
    used.add(at);
    hits++;
  }
  return { hits, all: asked.length > 0 && hits === asked.length, strong: hits >= 2 };
}

/** One word from its text, as it was written. */
const wordOf = (raw: string, text: string): NameWord => ({ raw, text, key: tidy(isArabic(text) ? arabicKey(text) : latinKey(text)) });

/**
 * A word inside a sentence can carry a joined Arabic particle: «لخالد», «وخالد», «بخالد», «للمثال», «ولخالد».
 * These are the names it may hold, the word itself first.
 */
function inSentence(word: NameWord): NameWord[] {
  const out = [word];
  const cut = (n: number, lead = '') => {
    const text = lead + word.text.slice(n);
    if (text.length >= 3) out.push(wordOf(lead + word.raw.replace(/[\u064B-\u0655\u0640]/g, '').slice(n), text));
  };
  if (!isArabic(word.text)) return out;
  if (/^[لوبفك]/.test(word.text)) cut(1);
  if (/^لل/.test(word.text)) cut(2, 'ال');
  if (/^[وف][لبك]/.test(word.text)) cut(2);
  if (/^[وف]لل/.test(word.text)) cut(3, 'ال');
  return out;
}

/** The word of a message that is this word of a name, as the name alone (its joined particle taken off). */
export const heardAs = (said: NameWord, word: NameWord): NameWord | undefined => inSentence(said).find((v) => sameWord(v, word));

/** Whether any word of the name appears, by sound, somewhere in a longer text (a whole message). */
/** Whether any word of the name appears, by sound, somewhere in a longer text (a whole message). */
export function heardIn(text: string, name: string): NameHit {
  const said = nameWords(text);
  const stored = nameWords(name);
  const hits = stored.filter((word) => said.some((s) => heardAs(s, word))).length;
  return { hits, all: stored.length > 0 && hits === stored.length, strong: hits >= 2 };
}
