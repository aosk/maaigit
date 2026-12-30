import type { Strings } from '../../i18n';

/** The doors of the control centre, what is behind each, and the search over all of it. No React here. */

export const DOORS = ['platforms', 'people', 'whatsapp', 'links', 'alerts', 'monitor', 'look'] as const;
export type DoorId = (typeof DOORS)[number];

type ItemId = keyof Strings['cc']['items'];

export interface Item {
  id: ItemId;
  door: DoorId;
  /** The section of the door's page to open (a Group's id); none for the top of the page. */
  group?: string;
  /** Somewhere else altogether. */
  href?: string;
  /** Other words people look for it by, in both languages. */
  words: string;
}

export const ITEMS: Item[] = [
  { id: 'platforms', door: 'platforms', words: 'منصة منصات منصاتي موقع مواقع platform platforms site sites' },
  { id: 'justice', door: 'platforms', group: 'justice', words: 'منصة عدلية عدل مستشار المرفق العدلي مسموح لهم ميزانية رمز دخول justice platform consultant allowed budget sign-in code' },
  { id: 'addPlatform', door: 'platforms', group: 'add', words: 'اضف اضافة منصة موقع متابعة مراقبة توقف تنبيه add platform site follow monitor uptime down alert' },
  { id: 'site', door: 'platforms', group: 'site', words: 'موقع مراقبة زوار زيارات site monitoring visitors' },
  { id: 'people', door: 'people', words: 'رقم ارقام شخص اشخاص اضافة اضف عضو فريق number numbers person people add member' },
  { id: 'teams', door: 'people', group: 'teams-list', words: 'فريق فرق ايام الاجازة ناجز team teams days off' },
  { id: 'duties', door: 'people', group: 'duties', words: 'متابعة متابعات مهمة مهام موعد follow-up duty task due' },
  { id: 'teamReminders', door: 'people', group: 'team-reminders', words: 'تذكير ساعات الارسال رقم التنبيه reminders hours alert number' },
  { id: 'contacts', door: 'people', group: 'contacts', words: 'جهات الاتصال استيراد اسماء vcf contacts import address book' },
  { id: 'reply', door: 'whatsapp', group: 'whatsapp', words: 'رد تلقائي ردود وضع الرد ذكي ثابت حجز موعد بدون رد هدوء انتظار reply replies automatic smart fixed booking quiet wait' },
  { id: 'courier', door: 'whatsapp', group: 'courier', words: 'مندوب مناديب توصيل عنوان الباب courier delivery address door' },
  { id: 'botSetup', door: 'whatsapp', group: 'bot-status', words: 'بوت الواتساب حالة البوت جهاز لابتوب اعادة تشغيل اخر ظهور bot whatsapp status device laptop restart last seen' },
  { id: 'botLink', door: 'whatsapp', group: 'bot-link', words: 'ربط الواتساب باركود رمز الربط link whatsapp qr pairing code' },
  { id: 'botKey', door: 'whatsapp', group: 'bot-key', words: 'مفتاح البوت مفتاح الجهاز فصل البوت bot key device key disconnect' },
  { id: 'botOrder', door: 'whatsapp', group: 'bot-order', words: 'رقم الطلب رقم الاوامر اوامر من الواتساب order number orders from whatsapp' },
  { id: 'botPin', door: 'whatsapp', group: 'bot-pin', words: 'رمز الموافقة رقم سري قفل الاوامر approval pin lock orders' },
  { id: 'ultron', door: 'whatsapp', group: 'ultron', words: 'الترون اولترون امر للابتوب كمبيوتر افتح برنامج ultron laptop computer order command open app' },
  { id: 'waBudget', door: 'whatsapp', group: 'wa-budget', words: 'ميزانية حد الواتساب ذكاء رفع الحد budget limit whatsapp ai raise' },
  { id: 'connections', door: 'links', group: 'connections', words: 'ربط اتصال claude grok gmail ايميل تقويم asana بوت تخزين واتساب connection connected email calendar bot storage whatsapp' },
  { id: 'calendar', door: 'links', group: 'calendar', words: 'تقويم اشتراك رابط ical calendar feed subscribe' },
  { id: 'keys', door: 'links', group: 'keys', words: 'مفتاح مفاتيح تجديد انتهاء صلاحية key keys api renew expiry' },
  { id: 'tradingBot', door: 'links', group: 'trading-bot', words: 'بوت التداول الاسهم الراجحي snb trading bot stocks broker' },
  { id: 'place', door: 'links', group: 'place', words: 'موقع مدينة مكان صلاة مواقيت المنطقة الزمنية location city place prayer time zone' },
  { id: 'notifications', door: 'alerts', group: 'notifications', words: 'اشعار اشعارات تنبيه تنبيهات موجز صلاة تذكير notification notifications alert briefing prayer reminder push' },
  { id: 'security', door: 'alerts', group: 'security', words: 'face id بصمة وجه قفل امان رمز passkey lock security pin' },
  { id: 'audit', door: 'alerts', group: 'audit', words: 'سجل العمليات تدقيق موافقات من سوى وش audit log safety approvals history' },
  { id: 'signOut', door: 'alerts', group: 'session', words: 'خروج تسجيل الخروج جلسة sign out log out session' },
  { id: 'health', door: 'monitor', words: 'صحة حالة فحص يشتغل عطل health status check working' },
  { id: 'cost', door: 'monitor', group: 'cost', words: 'تكلفة فلوس دولار توكنز استخدام cost money dollars tokens usage' },
  { id: 'server', door: 'monitor', group: 'server', words: 'خادم سيرفر ذاكرة معالج قرص استضافة render server memory cpu disk hosting' },
  { id: 'parts', door: 'monitor', group: 'mo-parts', words: 'كل الاجزاء اجزاء النظام ادارة مشرف نظرة عامة all parts system admin portal overview' },
  { id: 'usage', door: 'monitor', group: 'usage-hosting', words: 'استضافة فاتورة render ذاكرة معالج قرص خدمات hosting bill memory cpu disk services' },
  { id: 'activity', door: 'monitor', group: 'usage-activity', words: 'وش سوى معي طلبات مقترحات نسبة الموافقة what maai did requests proposals approval rate' },
  { id: 'tokens', door: 'monitor', group: 'usage-tokens', words: 'استخدام يوم بيوم توكنز حسب الميزة tokens usage day by day by feature' },
  { id: 'claudeUsage', door: 'monitor', group: 'usage-claude', words: 'claude anthropic حدود الاستخدام تكلفة ٣٠ يوم rate limits cost 30 days' },
  { id: 'agents', door: 'monitor', group: 'agents', words: 'وكيل وكلاء ايقاف تشغيل agent agents pause enable run' },
  { id: 'stockAgents', door: 'monitor', group: 'stock-agents', words: 'وكلاء الاسهم السوق تداول stocks agents market trading' },
  { id: 'look', door: 'look', group: 'look', words: 'لغة عربي انجليزي مظهر داكن فاتح تخطيط جوال language arabic english theme dark light layout' },
  { id: 'access', door: 'look', group: 'access', words: 'سهولة خط كبير تباين حركة بسيط accessibility large text contrast motion simple' },
  { id: 'voice', door: 'look', group: 'voice', words: 'صوت املاء مايك تحدث نطق voice dictation microphone speak' },
  { id: 'profile', door: 'look', href: '#/profile', words: 'ملف يعرف عني ذاكرة حقائق profile knows memory facts' },
];

/** Where an item lives: its own address, or its door's page with its section named. */
export const hrefOf = (item: Item): string => item.href ?? `#/settings/${item.door}${item.group ? `/${item.group}` : ''}`;

/** Letters alike however they are typed: no marks, one alef, one ya, any case. */
const fold = (s: string) => s.toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ال(?=\S{3})/g, '');

/** The items a search finds: every word typed must be in the item's title, its door's name or its other words. Titles first. */
export function findItems(query: string, cc: Strings['cc']): Item[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return ITEMS.map((item) => {
    const title = fold(cc.items[item.id]);
    const rest = fold(`${cc.doors[item.door]} ${item.words}`);
    const inTitle = words.every((w) => title.includes(w));
    return { item, score: inTitle ? 2 : words.every((w) => title.includes(w) || rest.includes(w)) ? 1 : 0 };
  })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.item);
}

/** The door and section an address names: "#/settings/people/teams-list". An unknown door is the home. */
export function readDoor(hash: string): { door: DoorId | ''; open: string } {
  const [, door = '', open = ''] = hash.replace(/^#\/?/, '').split('/');
  return (DOORS as readonly string[]).includes(door) ? { door: door as DoorId, open } : { door: '', open: '' };
}

const RECENT_MAX = 4;
/** The items opened lately, the newest first, each once. */
export const pushRecent = (list: string[], id: string): string[] => [id, ...list.filter((x) => x !== id)].slice(0, RECENT_MAX);
/** The item a door's section belongs to, for remembering what was opened. */
export const itemAt = (door: DoorId, open: string): Item | undefined => ITEMS.find((i) => !i.href && i.door === door && (i.group ?? '') === open);
