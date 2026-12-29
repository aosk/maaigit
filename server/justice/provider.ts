import type { MessageParam } from '../ai/claude.js';
import { toChat } from '../ai/grok.js';

/**
 * Another company's model answering «مستشار المرفق العدلي» in Claude's place, when the user chooses it in «منصاتي» → the justice platform.
 * The key stays on the server (JUSTICE_AI_KEY). Any service that speaks the OpenAI chat format will do: the usual ones
 * are known by how their keys begin, any other by JUSTICE_AI_URL.
 */

const KNOWN: { starts: string; name: string; url: string }[] = [
  { starts: 'xai-', name: 'xAI (Grok)', url: 'https://api.x.ai/v1' },
  { starts: 'gsk_', name: 'Groq', url: 'https://api.groq.com/openai/v1' },
  { starts: 'AIza', name: 'Google (Gemini)', url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { starts: 'sk-or-', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  { starts: 'sk-', name: 'OpenAI', url: 'https://api.openai.com/v1' },
];

const key = () => process.env.JUSTICE_AI_KEY?.trim() ?? '';

/** An Azure resource's own addresses. */
const AZURE = /\.(openai|services\.ai|cognitiveservices)\.azure\.com$/i;

/**
 * Azure's chat models, by the name a deployment gets unless it is changed, with dollars per million tokens in and out
 * (Global Standard, December 2026). Azure does not say through a key which are deployed.
 */
const AZURE_MODELS: Record<string, [number, number]> = {
  'gpt-6-luna': [0.1, 0.5],
  'DeepSeek-V4.1-Flash': [0.3, 1.2],
  'gpt-5.4-mini': [0.75, 4.5],
  'grok-4.3': [1.25, 2.5],
  'DeepSeek-V4-Pro': [1.74, 3.48],
  'Kimi-K2.6': [0.95, 4],
  'gpt-6.1-sol': [2, 10],
  'gpt-6-sol': [2, 10],
  'gpt-5.6-terra': [2, 12],
  'gpt-5.4': [2.5, 15],
  'gpt-5.5': [5, 30],
};
const DEAREST: [number, number] = [5, 30];

/** The models to pick from in Azure, cheapest first. */
export const azureModels = Object.entries(AZURE_MODELS).map(([name, [input, output]]) => ({ name, input, output }));

/** What an answer cost, in dollars: a fifth above the list price, since some regions charge that; a model not listed counts as the dearest. */
export function otherCost(model: string, input: number, output: number): number {
  const [perIn, perOut] = Object.entries(AZURE_MODELS).find(([name]) => name.toLowerCase() === model.toLowerCase())?.[1] ?? DEAREST;
  return ((input * perIn + output * perOut) / 1e6) * 1.2;
}

export interface Provider {
  name: string;
  url: string;
  problem?: string;
  /** The model's name is typed, not picked: Azure lists what it could offer, not what the user has deployed. */
  typed?: boolean;
  /** The deployment named in the address the user pasted. */
  suggested?: string;
  azure?: boolean;
}

/** Whose key is set, or why it cannot be used; null when none is. */
export function provider(): Provider | null {
  if (!key()) return null;
  const own = process.env.JUSTICE_AI_URL?.trim().replace(/\/+$/, '');
  if (own) {
    if (!URL.canParse(own) || new URL(own).protocol !== 'https:') return { name: 'JUSTICE_AI_URL', url: '', problem: 'JUSTICE_AI_URL must be an https:// address.' };
    const { hostname, origin, pathname } = new URL(own);
    // Azure shows its address in several forms (the resource alone, or a whole request to one deployment): any will do.
    if (AZURE.test(hostname)) return { name: 'Azure', url: `${origin}/openai/v1`, typed: true, azure: true, suggested: /\/deployments\/([^/]+)/.exec(pathname)?.[1] };
    return { name: hostname, url: own.replace(/\/chat\/completions$/, ''), typed: true };
  }
  if (key().startsWith('sk-ant-')) return { name: 'Anthropic', url: '', problem: 'JUSTICE_AI_KEY holds a Claude key. It is for another company’s key.' };
  const known = KNOWN.find((k) => key().startsWith(k.starts));
  return known ? { name: known.name, url: known.url } : { name: 'Unknown', url: '', problem: 'MAAI does not know whose key this is: add the service’s address (for Azure, its endpoint) as JUSTICE_AI_URL on Render.' };
}

async function call(path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const at = provider();
  if (!at || at.problem) throw new Error(at?.problem ?? 'No JUSTICE_AI_KEY on the server.');
  const res = await fetch(`${at.url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(at.azure ? { 'api-key': key() } : { authorization: `Bearer ${key()}` }), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(body ? 60_000 : 15_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const error = data.error as { message?: unknown } | string | undefined;
    const said = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : 'no reason given';
    // Some services repeat the key in what they say about it.
    throw new Error(`${at.name} ${res.status}: ${said.replaceAll(key(), '…').slice(0, 200)}`);
  }
  return data;
}

/** The models the key offers that may hold a conversation. */
export async function models(): Promise<string[]> {
  const { data } = await call('/models');
  const ids = Array.isArray(data) ? data.map((m: { id?: unknown } | null) => m?.id).filter((x): x is string => typeof x === 'string') : [];
  return [...new Set(ids.map((x) => x.replace(/^models\//, '')))].filter((x) => !/embed|whisper|tts|image|imagine|audio|realtime|moderation|dall-e|sora|video|veo|transcribe|guard/i.test(x)).sort();
}

export interface OtherAnswer {
  text: string;
  input: number;
  output: number;
}

export async function otherAnswer(model: string, system: string, messages: MessageParam[]): Promise<OtherAnswer> {
  const body = { model, messages: toChat(system, messages) };
  const data = await call('/chat/completions', { ...body, max_completion_tokens: 8000 }).catch((error: Error) => {
    // A service that does not know the limit by this name is asked without it.
    if (!/max_completion_tokens/.test(error.message)) throw error;
    return call('/chat/completions', body);
  });
  const text = (data.choices as { message?: { content?: unknown } }[] | undefined)?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error(`${model} answered with nothing.`);
  const usage = data.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
  return { text: text.trim(), input: Number(usage?.prompt_tokens) || 0, output: Number(usage?.completion_tokens) || 0 };
}
