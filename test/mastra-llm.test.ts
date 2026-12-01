import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, TransientError } from '../src/core/errors.ts';
import { createMastraLlm } from '../src/providers/llm/mastra-llm.ts';
import { ScriptSchema } from '../src/workflow/schemas.ts';

/** The real LLM adapter against a stubbed network: which errors mean "no attempt was made" (D4). */

const reply = (status: number) =>
  new Response(JSON.stringify({ type: 'error', error: { type: 'x', message: 'nope' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('Mastra LLM errors (D4)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const call = () =>
    createMastraLlm('anthropic/claude-haiku-5-5', { effort: 'low' }, 'test-key').generateObject({
      schema: ScriptSchema,
      system: 's',
      prompt: 'p',
    });

  it.each([401, 403])('HTTP %i is a config error', async (status) => {
    vi.stubGlobal('fetch', async () => reply(status));
    await expect(call()).rejects.toBeInstanceOf(ConfigError);
  });
  it('an overloaded API is transient', async () => {
    vi.stubGlobal('fetch', async () => reply(529));
    await expect(call()).rejects.toBeInstanceOf(TransientError);
  }, 60_000);
  it('no credit left is a config error, although Anthropic answers 400', async () => {
    // The body of a real reply.
    const body =
      '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';
    const fetchMock = vi.fn(
      async () => new Response(body, { status: 400, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toMatch(/add credit/i);
    expect((error as Error).message).not.toContain('is a key of');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('a rejected request stays a failed attempt', async () => {
    vi.stubGlobal('fetch', async () => reply(400));
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConfigError);
    expect(error).not.toBeInstanceOf(TransientError);
  });
});
