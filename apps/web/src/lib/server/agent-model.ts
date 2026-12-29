/**
 * The language model that plays the AI agent in the arena. It comes from whichever service this
 * server has a key for. All of them understand OpenAI's Chat Completions format.
 */
import 'server-only';

const TIMEOUT_MS = 15_000;
const MAX_ANSWER = 600;

interface Service {
  model: string;
  url: string;
  key?: string;
  /** Settings that only this service knows. */
  options?: Record<string, unknown>;
}

/** Something that the model can do instead of answering, with a JSON Schema of what it needs. */
export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelAnswer {
  model: string;
  text: string;
  /** What the model wants to do with the tool. It may contain anything. */
  call?: Record<string, unknown>;
}

function services(): Service[] {
  const setting = (name: string) => process.env[name]?.trim();
  const gemini = setting('GEMINI_API_KEY') || setting('GOOGLE_API_KEY');
  const openai = setting('OPENAI_API_KEY');
  const ollama = setting('OLLAMA_BASE_URL');
  const found: Service[] = [];
  if (gemini) {
    found.push({
      model: 'gemini-3.5-flash-lite',
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      key: gemini,
    });
  }
  if (openai) {
    found.push({
      model: 'gpt-6-luna',
      url: 'https://api.openai.com/v1/chat/completions',
      key: openai,
      options: { reasoning_effort: 'none', max_completion_tokens: 300 },
    });
  }
  if (ollama) {
    found.push({ model: 'llama3.2', url: `${ollama.replace(/\/+$/, '')}/v1/chat/completions` });
  }
  return found;
}

/** The model that answers first, or undefined if this server has none. */
export const modelName = (): string | undefined => services()[0]?.model;

async function ask(
  { model, url, key, options }: Service,
  instructions: string,
  message: string,
  tool: Tool
): Promise<ModelAnswer> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content: message },
      ],
      tools: [{ type: 'function', function: tool }],
      tool_choice: 'auto',
      ...options,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${model} answered with HTTP ${res.status}`);
  const { content, tool_calls: calls } = (await res.json()).choices[0].message;
  const call = calls?.[0]?.function;
  return {
    model,
    text: typeof content === 'string' ? content.trim().slice(0, MAX_ANSWER) : '',
    ...(call?.name === tool.name && { call: JSON.parse(call.arguments) }),
  };
}

/** Asks one service after the other. Returns null if none answers, for example over its quota. */
export async function askModel(
  instructions: string,
  message: string,
  tool: Tool
): Promise<ModelAnswer | null> {
  for (const service of services()) {
    try {
      return await ask(service, instructions, message, tool);
    } catch (err) {
      // Never contains the key: only the model and the status, or what the network said.
      console.warn('The AI agent did not answer:', err instanceof Error ? err.message : err);
    }
  }
  return null;
}
