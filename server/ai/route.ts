import { classify, client, textOf, type Tool } from './claude.js';
import { GROUP_KEYS, toolsForGroups, type ToolGroup } from './tools.js';

/** One line per group, so the cheap model knows what each is for. */
const DESCRIPTIONS: Record<ToolGroup, string> = {
  email: 'reading, searching, or drafting a reply to email',
  whatsapp: 'reading a WhatsApp conversation or drafting a WhatsApp reply',
  asana: 'reading, creating, or updating an Asana task',
  calendar: 'booking a meeting or setting a reminder',
  device: 'an action or a task on the user’s own laptop, phone or device: play a song, open YouTube, a site, a program or a file, volume, pause',
  contacts: 'finding a contact, or listing and managing teams and their members',
  followups: 'creating a follow-up or checking the follow-ups list',
  remember: 'remembering a lasting fact the user states about themselves',
};

const SYSTEM = `You route a personal assistant's turn to the tool groups it may need to act on the user's request.
The groups:
${GROUP_KEYS.map((k) => `- ${k}: ${DESCRIPTIONS[k]}`).join('\n')}
Rules:
- Return every group that could plausibly be needed to act on the latest request; more than one is fine.
- Err towards including a group when the user asks for an action, even if indirectly (a question whose natural next step is to reply, book, remind, or create something).
- Return an empty list only when the turn asks for information or is small talk and needs no action of these kinds (web search is always available separately).
- Judge from the user's own words only. Reply with the JSON shape you are given and nothing else.`;

const FORMAT: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['groups'],
  properties: { groups: { type: 'array', items: { type: 'string', enum: [...GROUP_KEYS] } } },
};

const isGroup = (g: unknown): g is ToolGroup => typeof g === 'string' && (GROUP_KEYS as readonly string[]).includes(g);

/**
 * The assistant tools the chat should offer this turn, chosen by a cheap first pass from the user's recent words.
 * An empty array means no assistant tools are needed (web search is added by the caller regardless). Null means the
 * router could not decide (no key, a failure, a malformed answer); the caller then falls back to offering all tools,
 * which is the behaviour from before the router. It never throws.
 */
export async function routeTools(said: string): Promise<Tool[] | null> {
  if (!client || !said.trim()) return null;
  try {
    const response = await classify({
      purpose: 'chat-route',
      system: SYSTEM,
      messages: [{ role: 'user', content: said.slice(-2000) }],
      effort: 'low',
      maxTokens: 150,
      format: FORMAT,
      standIn: false,
    });
    const parsed = JSON.parse(textOf(response.content)) as { groups?: unknown };
    if (!Array.isArray(parsed.groups)) return null;
    return toolsForGroups(parsed.groups.filter(isGroup));
  } catch {
    return null;
  }
}
