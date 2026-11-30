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

/** A script the mock "writes" from the masked idea: two shots and one shared description. */
export function mockScriptResponder(req: LlmRequest<unknown>): unknown {
  const idea = /<idea>([\s\S]*?)<\/idea>/.exec(req.prompt)?.[1]?.trim() ?? 'a quiet scene';
  const subject =
    idea
      .replace(/\[LINE\]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'a person alone at night';
  return {
    characterAndSetting: `A lone figure in a dim, rain-soaked city street at night, neon reflections, inspired by: ${subject}`,
    shots: [
      { prompt: 'Slow push-in on the figure standing still under a flickering streetlight, rain falling.' },
      { prompt: 'Close-up of the figure turning away and walking into the mist, camera holds as they go.' },
    ],
  };
}
