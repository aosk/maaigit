import type Anthropic from '@anthropic-ai/sdk';

/**
 * Grok (xAI) as a stand-in for Claude. When Claude cannot be reached or refuses the account (no credit, a bad key, a
 * rate limit, an outage), MAAI can hand the same request to Grok so the assistant and the agents keep answering.
 * Used only when XAI_API_KEY is set on the server, and only through claude.ts, which decides when.
 *
 * Grok speaks the OpenAI chat format, so a request is translated on the way out and the answer on the way back into
 * the shape the rest of MAAI already reads (text and tool calls). What does not carry over:
 * - Anthropic's own web search and page reading: left out, and Grok is told so (it must not answer from memory as if
 *   it had searched). The agents whose whole job is reading the web are never handed to it (see claude.ts).
 * - Claude's reasoning blocks from earlier turns: left out.
 * - PDFs: left out, with a line saying so. Pictures are passed on.
 */

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type Message = Anthropic.Beta.Messages.BetaMessage;

export interface StandInRequest {
  system: string;
  messages: MessageParam[];
  tools?: unknown[];
  /** A JSON schema the reply must follow. */
  format?: Record<string, unknown>;
}

const BASE = () => (process.env.XAI_BASE_URL?.trim() || 'https://api.x.ai/v1').replace(/\/+$/, '');
const KEY = () => process.env.XAI_API_KEY?.trim() ?? '';

/** Whether a Grok key is set on the server. */
export const grokConfigured = () => Boolean(KEY());

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | { type: string; text?: string; image_url?: { url: string } }[] | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

type Block = { type: string } & Record<string, unknown>;
/** A field that should be text, as text (anything else counts as empty). */
const str = (value: unknown) => (typeof value === 'string' ? value : '');

const textOfResult = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? (content as Block[]).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : b.type === 'image' ? '[a picture]' : '')).filter(Boolean).join('\n')
      : '';

/** One of MAAI's conversations, as Grok takes it. */
export function toChat(system: string, messages: MessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (typeof m.content === 'string') {
      // An instruction added mid-conversation is the operator's: Grok has only the one system role for it.
      out.push({ role: m.role === 'assistant' ? 'assistant' : m.role === 'user' ? 'user' : 'system', content: m.content });
      continue;
    }
    const blocks = m.content as unknown as Block[];
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: String(b.id), type: 'function' as const, function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) } }));
      // Reasoning and Anthropic's own search blocks are Claude's: there is nothing for Grok to do with them.
      if (text || calls.length) out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // A user turn: the results of tool calls first (each its own message), then what the person sent.
    for (const b of blocks.filter((x) => x.type === 'tool_result')) out.push({ role: 'tool', tool_call_id: String(b.tool_use_id), content: textOfResult(b.content) || (b.is_error ? 'The tool failed.' : 'Done.') });
    const parts: { type: string; text?: string; image_url?: { url: string } }[] = [];
    for (const b of blocks) {
      if (b.type === 'text') parts.push({ type: 'text', text: str(b.text) });
      else if (b.type === 'image') {
        const source = b.source as { type?: string; media_type?: string; data?: string; url?: string } | undefined;
        if (source?.type === 'base64' && source.data) parts.push({ type: 'image_url', image_url: { url: `data:${source.media_type ?? 'image/jpeg'};base64,${source.data}` } });
        else if (source?.type === 'url' && source.url) parts.push({ type: 'image_url', image_url: { url: source.url } });
      } else if (b.type === 'document') parts.push({ type: 'text', text: '[A PDF was attached here. It could not be passed on to you: say that you cannot read it right now.]' });
    }
    if (parts.length) out.push({ role: m.role === 'user' ? 'user' : 'system', content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n') : parts });
  }
  return out;
}

/** MAAI's own tools as Grok's functions. Anthropic's server tools (web search, page reading) have no place there. */
export function toFunctions(tools: unknown[] | undefined): { functions: { type: 'function'; function: { name: string; description?: string; parameters: unknown } }[]; dropped: string[] } {
  const functions: { type: 'function'; function: { name: string; description?: string; parameters: unknown } }[] = [];
  const dropped: string[] = [];
  for (const t of (tools ?? []) as { name?: string; description?: string; input_schema?: unknown; type?: string }[]) {
    if (t.input_schema && t.name) functions.push({ type: 'function', function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.input_schema } });
    else if (t.name) dropped.push(t.name);
  }
  return { functions, dropped };
}

/** The JSON object in an answer: the answer itself, or the object inside it when words or a code fence surround it. */
export function jsonIn(text: string): string {
  const whole = text.trim();
  try {
    JSON.parse(whole);
    return whole;
  } catch {
    const from = whole.indexOf('{');
    const to = whole.lastIndexOf('}');
    if (from < 0 || to <= from) throw new Error('Grok did not answer in the format asked for.');
    const inner = whole.slice(from, to + 1);
    JSON.parse(inner); // throws when it is not JSON either
    return inner;
  }
}

let model = '';
let modelAt = 0;

/** The Grok model to use: GROK_MODEL when set, else the newest general chat model the key offers (looked up every six hours). */
async function grokModel(ask: typeof fetch): Promise<string> {
  const set = process.env.GROK_MODEL?.trim();
  if (set) return set;
  if (model && Date.now() - modelAt < 6 * 3_600_000) return model;
  try {
    const res = await ask(`${BASE()}/models`, { headers: { authorization: `Bearer ${KEY()}` }, signal: AbortSignal.timeout(15_000) });
    const ids = res.ok ? ((await res.json()) as { data?: { id?: unknown }[] }).data?.map((x) => str(x.id)) ?? [] : [];
    const version = (id: string) => Number(/^grok-(\d+(?:\.\d+)?)/i.exec(id)?.[1] ?? -1);
    const lighter = (id: string) => /mini|fast|lite/i.test(id);
    // The newest numbered model, the full one before its lighter variants; not the image, code or build models.
    const ranked = ids.filter((id) => version(id) >= 0 && !/code|build|image|vision-only|imagine/i.test(id)).sort((a, b) => version(b) - version(a) || Number(lighter(a)) - Number(lighter(b)) || a.length - b.length);
    model = ranked[0] ?? '';
  } catch {
    model = '';
  }
  modelAt = Date.now();
  return model || 'grok-4';
}

interface ChatAnswer {
  model?: string;
  choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string } | string;
}

/** Asks Grok and gives its answer back in the shape of one of Claude's. `ask` is fetch, swapped in tests. */
export async function grokAnswer(req: StandInRequest, ask: typeof fetch = fetch): Promise<Message> {
  if (!grokConfigured()) throw new Error('No Grok key');
  const { functions, dropped } = toFunctions(req.tools);
  const notes = [
    dropped.length ? `You have no web search and cannot open web pages right now (${dropped.join(', ')} unavailable). Never present something as searched for or current: say when an answer needs a search you cannot do.` : '',
    req.format ? 'Answer with one JSON object that follows the schema given, and nothing else.' : '',
  ].filter(Boolean);
  const messages = toChat([req.system, ...notes].join('\n\n'), req.messages);
  const send = async (body: Record<string, unknown>) => {
    const res = await ask(`${BASE()}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${KEY()}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    const data = (await res.json().catch(() => ({}))) as ChatAnswer;
    return { res, data };
  };
  const base = { model: await grokModel(ask), messages, ...(functions.length ? { tools: functions } : {}) };
  let { res, data } = await send({ ...base, ...(req.format ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: req.format, strict: true } } } : {}) });
  if (res.status === 400 && req.format) {
    // The schema was not taken as a strict format: asked for in words instead, and checked below.
    const worded = [...messages];
    worded[0] = { role: 'system', content: `${str(messages[0].content)}\n\nThe JSON schema to follow:\n${JSON.stringify(req.format)}` };
    ({ res, data } = await send({ ...base, messages: worded }));
  }
  if (!res.ok) {
    const said = typeof data.error === 'string' ? data.error : data.error?.message;
    throw new Error(`Grok ${res.status}: ${String(said ?? 'no answer').slice(0, 200)}`);
  }
  const choice = data.choices?.[0];
  const calls = (choice?.message?.tool_calls ?? []).filter((c) => c.function?.name);
  let text = String(choice?.message?.content ?? '').trim();
  if (req.format && !calls.length) text = jsonIn(text);
  if (!text && !calls.length) throw new Error('Grok answered with nothing.');
  const content = [
    ...(text ? [{ type: 'text', text, citations: null }] : []),
    ...calls.map((c, i) => {
      let input: unknown;
      try {
        input = JSON.parse(c.function?.arguments || '{}');
      } catch {
        input = {};
      }
      // An id Claude would also accept, should the conversation go back to it.
      return { type: 'tool_use', id: String(c.id ?? `call_${i}`).replace(/[^a-zA-Z0-9_-]/g, '_'), name: String(c.function?.name), input };
    }),
  ];
  return {
    id: 'grok',
    type: 'message',
    role: 'assistant',
    model: String(data.model ?? base.model),
    content,
    stop_reason: calls.length ? 'tool_use' : choice?.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: Number(data.usage?.prompt_tokens) || 0, output_tokens: Number(data.usage?.completion_tokens) || 0 },
  } as unknown as Message;
}

/** For the tests: forget the model looked up. */
export function resetGrok(): void {
  model = '';
  modelAt = 0;
}
