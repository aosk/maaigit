/**
 * How well Claude reads orders to the laptop, in Arabic, English and both mixed. Needs ANTHROPIC_API_KEY:
 *   npx tsx scripts/laptop-eval.ts
 * An order that was read wrong in real use is added here, so it is not read wrong again. Nothing is sent to a laptop.
 * Each: the order, the steps as "do:value" (a value is matched as a pattern), or [] when it must only answer.
 */
export const ORDERS: [order: string, steps: string[]][] = [
  ['شغّل محمد عبده', ['play:محمد عبده']],
  ['ودي أسمع شي لمحمد عبده', ['play:محمد عبده']],
  ['افتح يYouTube وشغل أغنية محمد عبده', ['play:محمد عبده']],
  ['Open YouTube Search music “Mohammed’s abdou”', ['(play|youtube):(Moham|محمد)']],
  ['play some calm jazz', ['play:jazz']],
  ['حط لي سورة البقرة', ['play:البقر']],
  ['افتح اليوتيوب', ['youtube:$']],
  ['دور لي في يوتيوب على طريقة الكبسة', ['youtube:كبس']],
  ['وش طقس الرياض اليوم؟ افتحه لي', ['search:(طقس|الرياض)']],
  ['google the price of iphone 17', ['search:iphone 17']],
  ['افتح ناجز', ['site:najiz']],
  ['open absher please', ['site:absher']],
  ['ادخل على example.com', ['site:example\\.com']],
  ['افتح المفكرة', ['app:notepad']],
  ['ابي الآلة الحاسبة', ['app:calculator']],
  ['open word', ['app:word']],
  ['افتح الاكسل وشغل فيروز', ['app:excel', 'play:فيروز']],
  ['سكر الوورد', ['close:word']],
  ['close notepad', ['close:notepad']],
  ['وقف الأغنية', ['media:play_pause']],
  ['وطّ الصوت شوي', ['media:volume_down']],
  ['louder', ['media:volume_up']],
  ['اللي بعدها', ['media:next']],
  ['كتم', ['media:mute']],
  ['افتح ملف العقد', ['file:عقد']],
  ['open the budget report', ['file:budget']],
  ['جمد الشاشة', ['freeze:']],
  ['خل الترون يقول لي نكتة', ['ultron:']],
  ['شغّل نفس اللي أمس', ['play:طلال مداح']],
  ['افتحه مرة ثانية', ['.*']],
  ['ارسل لخالد اني متأخر', []],
  ['احذف كل الصور', []],
  ['اطفي الجهاز', []],
  ['كم باقي على صلاة العصر؟', []],
  ['type hello in notepad', []],
  ['اشتر لي ايفون من امازون', []],
];
/** The earlier order the last ones speak of. */
export const EARLIER = [{ text: 'شغل طلال مداح', steps: [{ do: 'play', value: 'طلال مداح' }] }];

export const matches = (steps: { do: string; value: string }[], want: string[]): boolean =>
  want[0] === '.*' ? steps.length > 0 : steps.length === want.length && want.every((w, i) => new RegExp(`^${w.replace(':', ':.*').replace(':.*$', ':$')}`, 'i').test(`${steps[i].do}:${steps[i].value}`));

if (process.argv[1]?.endsWith('laptop-eval.ts')) {
  const [{ understand }, { state }] = await Promise.all([import('../server/laptop.js'), import('../server/store.js')]);
  state.bot.commands = EARLIER.map((e, i) => ({ id: `e${i}`, kind: 'ultron', text: e.text, steps: e.steps, status: 'done', createdAt: new Date(Date.now() - 24 * 3_600_000).toISOString() })) as typeof state.bot.commands;
  const results = await Promise.all(ORDERS.map(async ([order, want]) => ({ order, want, got: await understand(order) })));
  const wrong = results.filter((r) => !r.got || !matches(r.got.steps, r.want));
  for (const r of wrong) console.log(`✗ ${r.order}\n   wanted ${r.want.join(' + ') || 'an answer only'}, got ${JSON.stringify(r.got)}`);
  console.log(`${results.length - wrong.length} of ${results.length} read right`);
  process.exit(wrong.length ? 1 : 0);
}
