import path from 'node:path';
import { ConfigError } from '../core/errors.ts';
import { createFakeFalTransport, type FakeFaults } from './fal/fake-transport.ts';
import { createRealFalTransport } from './fal/real-transport.ts';
import { type FalModelSpec, type FalTransport, falProvider } from './fal/transport.ts';
import { createMastraLlm } from './llm/mastra-llm.ts';
import { createMockLlm, mockScriptResponder } from './llm/mock-llm.ts';
import type { LlmPrices, LlmSettings } from './llm/options.ts';
import { STT_MODELS } from './stt/registry.ts';
import { TTS_MODELS } from './tts/registry.ts';
import type { LlmProvider, SttProvider, TtsProvider, VideoProvider } from './types.ts';
import { VIDEO_MODELS } from './video/registry.ts';

/**
 * Builds providers by config key. `mock` swaps the transport, not the models: the real mappers run
 * against each model's mock, offline.
 */
export type Providers = {
  readonly mode: 'real' | 'mock';
  tts(model: string): TtsProvider;
  stt(model: string): SttProvider;
  video(model: string): VideoProvider;
  llm(model: string, settings: LlmSettings): LlmProvider;
};

function pick<T>(registry: Record<string, T>, key: string, what: string): T {
  const spec = registry[key];
  if (!spec) {
    throw new ConfigError(`Unknown ${what} "${key}". Known: ${Object.keys(registry).join(', ')}`);
  }
  return spec;
}

export function allFalSpecs(): FalModelSpec<unknown, unknown>[] {
  return [
    ...Object.values(TTS_MODELS),
    ...Object.values(STT_MODELS),
    ...Object.values(VIDEO_MODELS),
  ] as unknown as FalModelSpec<unknown, unknown>[];
}

export function createProvidersFromTransport(
  transport: FalTransport,
  llmFactory: (model: string, settings: LlmSettings) => LlmProvider,
): Providers {
  return {
    mode: transport.kind === 'fake' ? 'mock' : 'real',
    tts: (model) => falProvider(pick(TTS_MODELS, model, 'TTS_MODEL'), transport),
    stt: (model) => falProvider(pick(STT_MODELS, model, 'STT_MODEL'), transport),
    video: (model) => falProvider(pick(VIDEO_MODELS, model, 'VIDEO_MODEL'), transport),
    llm: llmFactory,
  };
}

export function createRealProviders(env: {
  FAL_KEY?: string | undefined;
  LLM_API_KEY?: string | undefined;
  LLM_PRICES: LlmPrices;
}): Providers {
  if (!env.FAL_KEY) throw new ConfigError('FAL_KEY is not set. Add it to .env (see .env.example).');
  const llmKey = env.LLM_API_KEY;
  if (!llmKey) throw new ConfigError('LLM_API_KEY is not set. Add it to .env (see .env.example).');
  return createProvidersFromTransport(createRealFalTransport(env.FAL_KEY), (model, settings) =>
    createMastraLlm(model, settings, llmKey, env.LLM_PRICES),
  );
}

export function createMockProviders(opts: {
  dir: string;
  delayMs?: number;
  faults?: FakeFaults;
  llm?: LlmProvider;
}): Providers & { transport: ReturnType<typeof createFakeFalTransport> } {
  const responders = Object.fromEntries(allFalSpecs().map((s) => [s.endpointId, s.mock]));
  const transport = createFakeFalTransport({
    dir: path.resolve(opts.dir),
    responders,
    ttsEndpoints: Object.values(TTS_MODELS).map((s) => s.endpointId),
    ...(opts.delayMs !== undefined ? { delayMs: opts.delayMs } : {}),
    ...(opts.faults ? { faults: opts.faults } : {}),
  });
  const llm = opts.llm ?? createMockLlm((req) => mockScriptResponder(req));
  return { ...createProvidersFromTransport(transport, () => llm), transport };
}
