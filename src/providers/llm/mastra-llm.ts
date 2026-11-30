import { Agent } from '@mastra/core/agent';
import type { LlmProvider, LlmRequest, LlmResult } from '../types.ts';
import { estimateLlmCost, type LlmSettings, providerOptionsFor } from './options.ts';

/**
 * LlmProvider over Mastra's model router (ADR 0011). The router reads the provider key from the
 * environment itself (ANTHROPIC_API_KEY for `anthropic/...`). Mastra passes the zod schema to the
 * provider's native structured output and validates the reply against it.
 */
export function createMastraLlm(model: string, settings: LlmSettings): LlmProvider {
  const agent = new Agent({
    id: 'script-writer',
    name: 'Script writer',
    instructions: 'You write visual prompts for short vertical videos.',
    model,
  });
  return {
    model,
    async generateObject<T>(req: LlmRequest<T>, signal?: AbortSignal): Promise<LlmResult<T>> {
      const started = Date.now();
      const res = await agent.generate(req.prompt, {
        instructions: req.system,
        structuredOutput: { schema: req.schema },
        providerOptions: providerOptionsFor(model, settings),
        modelSettings: { maxRetries: 2, temperature: 0.7 },
        ...(signal ? { abortSignal: signal } : {}),
      });
      const object = res.object as T | undefined;
      if (object === undefined || object === null) {
        throw new Error(`LLM returned no object (finish reason: ${res.finishReason ?? 'unknown'})`);
      }
      const inputTokens = Number(res.usage?.inputTokens ?? 0);
      const outputTokens = Number(res.usage?.outputTokens ?? 0);
      return {
        object: req.schema.parse(object),
        model,
        inputTokens,
        outputTokens,
        costUsd: estimateLlmCost(model, inputTokens, outputTokens),
        latencyMs: Date.now() - started,
      };
    },
  };
}
