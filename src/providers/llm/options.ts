import {
  getModelReasoningOptions,
  getProviderConfig,
  modelSupportsStructuredOutput,
  parseModelString,
} from '@mastra/core/llm';

/**
 * What differs between LLMs (ADR 0015): provider options and the list price.
 * Capabilities come from the installed Mastra registry, so any router model works from
 * config. The script stage never sees any of this.
 */

export type LlmSettings = { effort: 'low' | 'medium' | 'high' };

/** USD per 1M tokens, by model string. */
export type LlmPrices = Record<string, { input: number; output: number }>;

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type ProviderOptions = Record<string, Record<string, JsonValue>>;
type OptionsMapper = {
  /** Sent to every model of the provider. */
  base?: ProviderOptions[string];
  /** Sent only to a model that lists the effort value. */
  effort: (effort: LlmSettings['effort']) => ProviderOptions[string];
};

/** The key is the provider prefix of the model string. Other providers run on their defaults. */
const MAPPERS: Record<string, OptionsMapper> = {
  // Native JSON output (output_config.format).
  anthropic: { base: { structuredOutputMode: 'outputFormat' }, effort: (effort) => ({ effort }) },
  // Native structured output is the default.
  google: { effort: (effort) => ({ thinkingConfig: { thinkingLevel: effort } }) },
};

export function providerOf(model: string): string {
  return parseModelString(model).provider ?? model;
}

function acceptsEffort(model: string, effort: LlmSettings['effort']): boolean {
  return (getModelReasoningOptions(model) ?? []).some(
    (o) => o.type === 'effort' && o.values.includes(effort),
  );
}

export function providerOptionsFor(model: string, settings: LlmSettings): ProviderOptions {
  const provider = providerOf(model);
  const mapper = MAPPERS[provider];
  if (!mapper) return {};
  const effort = acceptsEffort(model, settings.effort) ? mapper.effort(settings.effort) : {};
  return { [provider]: { ...mapper.base, ...effort } };
}

/** Why the model string cannot work, or null. */
export function llmModelProblem(model: string): string | null {
  const { provider, modelId } = parseModelString(model);
  if (provider && modelId && getProviderConfig(provider)) return null;
  return `Unknown LLM_MODEL "${model}": use "provider/model" with a provider of Mastra's model router`;
}

/** What will not work as configured. Not errors: the installed registry can be older than a model. */
export function llmWarnings(model: string, effort: LlmSettings['effort'], prices: LlmPrices): string[] {
  const { provider, modelId } = parseModelString(model);
  const known = provider ? getProviderConfig(provider)?.models.includes(modelId) : false;
  const warnings: string[] = [];
  if (!known) warnings.push(`${model} is not in the installed model list: check the spelling`);
  if (!MAPPERS[providerOf(model)] || !acceptsEffort(model, effort)) {
    warnings.push(`LLM_EFFORT=${effort} is not sent to ${model}: it runs on its default`);
  }
  if (modelSupportsStructuredOutput(model) !== true) {
    warnings.push(`${model} has no known native JSON output: the schema goes in the prompt`);
  }
  if (!priceOf(model, prices)) {
    warnings.push(`no price for ${model}: its cost is not recorded. Set LLM_PRICES in .env`);
  }
  return warnings;
}

/** List prices per 1M tokens (input, output), Nov 2026, from ADR 0011. */
export const LIST_PRICES: LlmPrices = {
  'anthropic/claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'anthropic/claude-sonnet-5-5': { input: 2, output: 10 },
  'google/gemini-3.8-flash': { input: 0.75, output: 3.75 },
};

function priceOf(model: string, prices: LlmPrices) {
  return prices[model] ?? LIST_PRICES[model];
}

/** null, never 0, when the price is unknown. */
export function estimateLlmCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  prices: LlmPrices = {},
): number | null {
  const p = priceOf(model, prices);
  if (!p) return null;
  return Math.round(((inputTokens * p.input + outputTokens * p.output) / 1_000_000) * 1e8) / 1e8;
}
