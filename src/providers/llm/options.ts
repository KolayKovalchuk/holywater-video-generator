/**
 * Per-provider options mappers (ADR 0011): provider settings live here, so the script stage never
 * sees them. The key is the provider prefix of the Mastra model router string.
 */

export type LlmSettings = { effort: 'low' | 'medium' | 'high' };

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type OptionsMapper = (settings: LlmSettings) => Record<string, Record<string, JsonValue>>;

/** Anthropic: native JSON output (output_config.format) and low effort for a small, schema-bound task. */
const anthropicOptions: OptionsMapper = (s) => ({
  anthropic: { structuredOutputMode: 'outputFormat', effort: s.effort },
});

/** Google (the fallback): native structured output is the default; keep thinking short. */
const googleOptions: OptionsMapper = (s) => ({
  google: { thinkingConfig: { thinkingLevel: s.effort } },
});

const MAPPERS: Record<string, OptionsMapper> = {
  anthropic: anthropicOptions,
  google: googleOptions,
};

export function providerOf(model: string): string {
  return model.split('/')[0] ?? model;
}

export function providerOptionsFor(model: string, settings: LlmSettings) {
  const mapper = MAPPERS[providerOf(model)];
  return mapper ? mapper(settings) : {};
}

/** List prices per 1M tokens (input, output), Nov 2026, from ADR 0011. */
export const LLM_PRICES: Record<string, { input: number; output: number }> = {
  'anthropic/claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'anthropic/claude-sonnet-5-5': { input: 2, output: 10 },
  'google/gemini-3.8-flash': { input: 0.75, output: 3.75 },
};

export function estimateLlmCost(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = LLM_PRICES[model];
  if (!p) return null;
  return Math.round(((inputTokens * p.input + outputTokens * p.output) / 1_000_000) * 1e8) / 1e8;
}
