import type { LlmProvider, LlmRequest, LlmResult } from '../types.ts';

/**
 * Offline LlmProvider. `respond` gets the request and the call number (1-based) and returns the
 * raw object; the result is still checked against the request's schema, as with a real model.
 * Every call is recorded, so tests can assert what reached the LLM.
 */
export type MockLlm = LlmProvider & { calls: { system: string; prompt: string }[] };

export function createMockLlm(respond: (req: LlmRequest<unknown>, call: number) => unknown): MockLlm {
  const calls: { system: string; prompt: string }[] = [];
  return {
    model: 'mock:llm',
    calls,
    async generateObject<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
      calls.push({ system: req.system, prompt: req.prompt });
      const raw = respond(req as LlmRequest<unknown>, calls.length);
      return {
        object: req.schema.parse(raw),
        model: 'mock:llm',
        inputTokens: Math.ceil((req.system.length + req.prompt.length) / 4),
        outputTokens: Math.ceil(JSON.stringify(raw ?? null).length / 4),
        costUsd: 0,
        latencyMs: 1,
      };
    },
  };
}

/**
 * A script the mock "writes" from the idea: two shots and one shared description. An idea with no
 * [LINE] is the line itself, so the mock uses only its first half, as a real script must not copy it.
 */
export function mockScriptResponder(req: LlmRequest<unknown>): unknown {
  const idea = /<idea>([\s\S]*?)<\/idea>/.exec(req.prompt)?.[1]?.trim() ?? 'a quiet scene';
  const words = idea
    .replace(/\[LINE\]/g, '')
    .split(/\s+/)
    .filter((w) => w.length > 0);
  const kept = idea.includes('[LINE]') ? words : words.slice(0, Math.floor(words.length / 2));
  const subject = kept.join(' ') || 'a person alone at night';
  return {
    characterAndSetting: `A lone figure in a dim, rain-soaked city street at night, neon reflections, inspired by: ${subject}`,
    shots: [
      { prompt: 'Slow push-in on the figure standing still under a flickering streetlight, rain falling.' },
      { prompt: 'Close-up of the figure turning away and walking into the mist, camera holds as they go.' },
    ],
  };
}
