import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkKeysAndModels, configForRun } from '../src/cli/common.ts';
import { loadConfig, runSettingsFrom } from '../src/config/config.ts';
import { ConfigError } from '../src/core/errors.ts';
import { createRealProviders } from '../src/providers/index.ts';
import { createMastraLlm } from '../src/providers/llm/mastra-llm.ts';
import { llmModelProblem, llmWarnings } from '../src/providers/llm/options.ts';
import { ScriptSchema } from '../src/workflow/schemas.ts';

/** Any model of Mastra's router can be the script LLM through config alone (ADR 0015). No network. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('key and model check', () => {
  const real = (env: NodeJS.ProcessEnv) => checkKeysAndModels(loadConfig({ FAL_KEY: 'x', ...env }), 'real');

  it.each(['nope/model', 'no-provider', 'openai/', ''])('model "%s" is refused at start', (model) => {
    expect(llmModelProblem(model)).toMatch(/Unknown LLM_MODEL/);
  });

  it.each(['anthropic/claude-haiku-5-5', 'openai/gpt-5', 'google/gemini-3.8-flash'])(
    '%s needs LLM_API_KEY and nothing else',
    (LLM_MODEL) => {
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      expect(() => real({ LLM_MODEL, OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x' })).toThrow(/LLM_API_KEY/);
      expect(() => real({ LLM_MODEL, LLM_API_KEY: '' })).toThrow(ConfigError);
      expect(() => real({ LLM_MODEL, LLM_API_KEY: 'x' })).not.toThrow();
    },
  );

  it('real providers are never built without the key', () => {
    expect(() => createRealProviders({ FAL_KEY: 'x' })).toThrow(/LLM_API_KEY/);
  });
});

describe('a resumed run', () => {
  const settings = runSettingsFrom(loadConfig({ LLM_MODEL: 'openai/gpt-5' }), {
    review: true,
    subtitles: true,
    reuseGenerations: false,
  });
  const now = (LLM_MODEL: string) => loadConfig({ FAL_KEY: 'x', LLM_API_KEY: 'k', LLM_MODEL });

  it('keeps its model when the provider is the same', () => {
    expect(configForRun(now('openai/gpt-4o'), settings).LLM_MODEL).toBe('openai/gpt-5');
  });
  it.each(['anthropic/claude-haiku-5-5', 'openrouter/openai/gpt-5'])(
    "never sends another provider's key (%s)",
    (model) => {
      expect(() => configForRun(now(model), settings)).toThrow(ConfigError);
    },
  );
});

const VENDOR_KEYS = ['ANTHROPIC', 'OPENAI', 'GOOGLE', 'DEEPSEEK', 'OPENROUTER'].map((v) => `${v}_API_KEY`);

type Body = Record<string, unknown>;

async function requestFor(model: string): Promise<{ body: Body; text: string; headers: Headers }> {
  // A vendor variable left in the environment must not be used.
  for (const k of VENDOR_KEYS) vi.stubEnv(k, 'wrong-key');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let text = '';
  let headers = new Headers();
  vi.stubGlobal(
    'fetch',
    async (_url: unknown, init?: { body?: string; headers?: ConstructorParameters<typeof Headers>[0] }) => {
      text = String(init?.body ?? '');
      headers = new Headers(init?.headers);
      return new Response('{"error":{"message":"no"}}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    },
  );
  await createMastraLlm(model, { effort: 'low' }, 'right-key')
    .generateObject({ schema: ScriptSchema, system: 's', prompt: 'p' })
    .catch(() => {});
  return { body: JSON.parse(text) as Body, text, headers };
}

describe('what is sent to a model', () => {
  it.each([
    'anthropic/claude-haiku-5-5',
    'openai/gpt-5',
    'google/gemini-3.8-flash',
    'deepseek/deepseek-chat',
    'openrouter/anthropic/claude-haiku-5.5',
  ])('%s gets LLM_API_KEY, not a vendor variable', async (model) => {
    const { headers } = await requestFor(model);
    const all = JSON.stringify([...headers]);
    expect(all).toContain('right-key');
    expect(all).not.toContain('wrong-key');
  });
  it('Haiku 5.5: native JSON and effort, no temperature', async () => {
    const { body } = await requestFor('anthropic/claude-haiku-5-5');
    expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    expect(body).not.toHaveProperty('temperature');
  });
  it('a Claude model with no effort levels gets none', async () => {
    const { body } = await requestFor('anthropic/claude-haiku-4-5');
    expect(body.output_config).not.toHaveProperty('effort');
    expect(body.output_config).toMatchObject({ format: { type: 'json_schema' } });
    expect(body.temperature).toBe(0.7);
  });
  it('Gemini 3.8 Flash gets a thinking level, Gemini 2.5 Flash does not', async () => {
    const a = await requestFor('google/gemini-3.8-flash');
    expect(a.text).toContain('"thinkingLevel":"low"');
    expect(a.text).toContain('"responseSchema"');
    const b = await requestFor('google/gemini-2.5-flash');
    expect(b.text).not.toContain('thinkingLevel');
  });
  it('OpenAI: native JSON', async () => {
    const { body } = await requestFor('openai/gpt-5');
    expect(body.text).toMatchObject({ format: { type: 'json_schema' } });
    expect(body).not.toHaveProperty('temperature');
  });
  it('a model with no native JSON gets the schema in the prompt', async () => {
    const { body, text } = await requestFor('deepseek/deepseek-chat');
    expect(body).not.toHaveProperty('response_format');
    expect(text).toContain('characterAndSetting');
  });
});

describe('start warnings', () => {
  it('the default model has none', () => {
    expect(llmWarnings('anthropic/claude-haiku-5-5', 'low')).toEqual([]);
  });
  it('says what will not work as configured', () => {
    const w = llmWarnings('openai/not-a-real-model', 'low').join('\n');
    expect(w).toContain('not in the installed model list');
    expect(w).toContain('LLM_EFFORT');
    expect(llmWarnings('deepseek/deepseek-chat', 'low').join()).toContain('JSON');
  });
});
