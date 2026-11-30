import { Agent } from '@mastra/core/agent';
import { ConfigError, TransientError } from '../../core/errors.ts';
import type { LlmProvider, LlmRequest, LlmResult } from '../types.ts';
import {
  estimateLlmCost,
  type LlmPrices,
  type LlmSettings,
  providerOf,
  providerOptionsFor,
} from './options.ts';

/**
 * A refused key or an unreachable API is not an answer from the model, so it must not use up a
 * script attempt. Everything else (a schema failure, a refusal, a timeout) stays a failed attempt.
 */
export function classifyLlmError(error: unknown, model: string): unknown {
  const e = error as { name?: string; message?: string; statusCode?: number; isRetryable?: boolean };
  if (e?.name !== 'AI_APICallError') return error;
  if (e.statusCode === 401 || e.statusCode === 403) {
    return new ConfigError(
      `LLM ${model}: HTTP ${e.statusCode}: ${e.message}. Check that LLM_API_KEY is a key of ${providerOf(model)}.`,
    );
  }
  if (e.isRetryable) return new TransientError(`LLM ${model}: ${e.statusCode ?? 'network'}: ${e.message}`);
  return error;
}

/**
 * LlmProvider over Mastra's model router (ADR 0011, ADR 0015). Mastra passes the zod schema to the
 * provider's native structured output, or puts it in the prompt for a model that has none. It also
 * drops a temperature the model does not take.
 */
export function createMastraLlm(
  model: string,
  settings: LlmSettings,
  apiKey: string,
  prices: LlmPrices = {},
): LlmProvider {
  const agent = new Agent({
    id: 'script-writer',
    name: 'Script writer',
    instructions: 'You write visual prompts for short vertical videos.',
    // An explicit key: the router then never looks for a vendor's own variable.
    model: { id: model as `${string}/${string}`, apiKey },
  });
  return {
    model,
    async generateObject<T>(req: LlmRequest<T>, signal?: AbortSignal): Promise<LlmResult<T>> {
      const started = Date.now();
      const res = await agent
        .generate(req.prompt, {
          instructions: req.system,
          structuredOutput: { schema: req.schema, jsonPromptInjection: 'auto' },
          providerOptions: providerOptionsFor(model, settings),
          modelSettings: { maxRetries: 2, temperature: 0.7 },
          ...(signal ? { abortSignal: signal } : {}),
        })
        .catch((error: unknown) => {
          throw classifyLlmError(error, model);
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
        costUsd: estimateLlmCost(model, inputTokens, outputTokens, prices),
        latencyMs: Date.now() - started,
      };
    },
  };
}
