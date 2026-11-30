import {
  getModelReasoningOptions,
  getProviderConfig,
  modelSupportsStructuredOutput,
  parseModelString,
} from '@mastra/core/llm';

/**
 * What differs between LLMs (ADR 0015): provider options.
 * Capabilities come from the installed Mastra registry, so any router model works from
 * config. The script stage never sees any of this.
 */

export type LlmSettings = { effort: 'low' | 'medium' | 'high' };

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
export function llmWarnings(model: string, effort: LlmSettings['effort']): string[] {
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
  return warnings;
}
