import { createStep } from '@mastra/core/workflows';
import { ConfigError, errorMessage, StageError, TransientError } from '../../core/errors.ts';
import { generateOnceSync } from '../../generation/generate-once.ts';
import { leaksLine } from '../../text/leak.ts';
import { LINE_PLACEHOLDER, maskLeaks, parseLine } from '../../text/line.ts';
import type { PipelineDeps } from '../deps.ts';
import { type Parsed, type Script, ScriptLoopSchema, ScriptResultSchema, ScriptSchema } from '../schemas.ts';

/**
 * script (LLM, ADR 0011, ADR 0014): one shared character-and-setting description plus 2 shot prompts.
 * A quoted line is replaced by [LINE] before the call. With no quotes the whole idea is the line,
 * and the LLM sees it, or it would have nothing to write about. Either way an attempt whose output
 * contains the line's words fails. A schema failure is retried with the validation error as
 * feedback, up to SCRIPT_MAX_ATTEMPTS, then the run fails.
 *
 * The LLM always writes 2 shots, because the shot count depends on the voiceover's length, which
 * is known only after TTS. Shot 1 must work alone; a 1-shot video uses shot 1 only.
 */

const ABOUT_QUOTED = `The idea you get has its spoken line replaced by ${LINE_PLACEHOLDER}. You never see that line. An off-screen narrator speaks it over the video, so the pictures must fit a spoken line without showing anyone speak.`;

const ABOUT_UNQUOTED =
  'The idea is itself the spoken line. An off-screen narrator reads all of it aloud, word for word, over the video, so show the scene it describes, without showing anyone speak.';

const RULE_QUOTED = `Never write ${LINE_PLACEHOLDER}, and never make up or quote words for the line.`;

const RULE_UNQUOTED =
  'Describe what the camera sees in your own words. Never copy the whole idea into your answer, and never quote it.';

export function buildSystemPrompt(quoted: boolean): string {
  return `You write visual prompts for a short vertical (9:16) video in a drama series.

${quoted ? ABOUT_QUOTED : ABOUT_UNQUOTED}

Return:
- characterAndSetting: one concrete visual description of the main character(s) and the setting, shared by both shots so they look like one scene: age, look, clothes, place, time of day, light, mood.
- shots: exactly 2 shots. Shot 1 must work on its own as the whole video. Shot 2 continues from the end of shot 1, in the same place, with the same character(s). Each shot prompt says what the camera sees, the framing, the camera movement and the action, in 1 to 3 sentences.

Rules:
- No dialogue: nobody talks, whispers, sings or moves their lips.
- No text on screen: no captions, subtitles, signs or letters with words.
- ${quoted ? RULE_QUOTED : RULE_UNQUOTED}
- Vertical framing: keep the subject in the centre, in medium or close shots.`;
}

export function buildScriptPrompt(idea: string, feedback: string | null): string {
  const parts = [`<idea>${idea}</idea>`];
  if (feedback) parts.push(`Your previous answer was rejected: ${feedback}\nFix this and answer again.`);
  return parts.join('\n\n');
}

/** The reason the previous attempt was rejected, as `buildScriptPrompt` wrote it (for `pnpm report`). */
export function feedbackIn(prompt: string): string | null {
  return (
    /\nYour previous answer was rejected: ([\s\S]*)\nFix this and answer again\.$/.exec(prompt)?.[1] ?? null
  );
}

/** The idea as the LLM sees it: masked when it has quotes, else whole (ADR 0014). */
export function ideaForLlm(parsed: Parsed): string {
  return parsed.quoted ? parsed.maskedIdea : parsed.line;
}

/** Rules the zod schema alone does not express. Returns a problem description, or null. */
export function checkScript(script: Script, line: string, parts: string[] = []): string | null {
  if (script.shots.length !== 2) return `"shots" must have exactly 2 items, got ${script.shots.length}.`;
  if (script.characterAndSetting.trim().length < 20) return '"characterAndSetting" is too short.';
  const short = script.shots.findIndex((s) => s.prompt.trim().length < 15);
  if (short >= 0) return `shot ${short + 1} prompt is too short.`;
  const all = [script.characterAndSetting, ...script.shots.map((s) => s.prompt)].join(' ');
  if (all.includes(LINE_PLACEHOLDER)) return `the output contains ${LINE_PLACEHOLDER}.`;
  if (leaksLine(all, line, parts)) return 'the output contains the words of the spoken line.';
  return null;
}

export function createScriptStep(deps: PipelineDeps) {
  return createStep({
    id: 'script',
    description:
      'LLM writes the shared description and 2 shot prompts from the idea, with a quoted line masked',
    inputSchema: ScriptLoopSchema,
    outputSchema: ScriptLoopSchema,
    execute: async ({ inputData, tracingContext }) => {
      const { ctx, parsed } = inputData;
      const attempt = inputData.attempt + 1;
      const settings = ctx.settings.llm;
      const llm = deps.providers.llm(settings.model, { effort: settings.effort });
      const idea = ideaForLlm(parsed);
      const system = buildSystemPrompt(parsed.quoted);
      const prompt = buildScriptPrompt(idea, inputData.feedback);
      // A quoted line must never reach the LLM (CLAUDE.md, "The word-for-word guarantee"). Only the
      // idea can carry it: the system prompt is fixed text.
      const { parts } = parseLine(ctx.idea);
      if (parsed.quoted && maskLeaks(idea, parts)) {
        throw new StageError('script', 'the masked idea still contains the spoken line');
      }
      try {
        const { result } = await generateOnceSync(
          { ...deps, span: tracingContext?.currentSpan },
          {
            runId: ctx.runId,
            stage: 'script',
            shotIndex: null,
            attempt,
            providerKind: 'llm',
            model: llm.model,
          },
          { system, prompt, effort: settings.effort },
          async (signal, span) => {
            const r = await llm.generateObject({ schema: ScriptSchema, system, prompt, span }, signal);
            return r.object;
          },
          { timeoutMs: settings.timeoutMs, reuse: ctx.settings.options.reuseGenerations },
        );
        const problem = checkScript(result, parsed.line, parts);
        if (problem) {
          deps.logger.warn(`script try ${attempt}: rejected`, { reason: problem });
          return { ...inputData, attempt, ok: false, feedback: problem, script: null };
        }
        return { ...inputData, attempt, ok: true, feedback: null, script: result };
      } catch (error) {
        // A wrong key or an outage is not an answer from the model: fail the run, and let a resume try again.
        if (error instanceof StageError || error instanceof ConfigError || error instanceof TransientError) {
          throw error;
        }
        const reason = errorMessage(error).slice(0, 600);
        deps.logger.warn(`script try ${attempt}: failed`, { reason });
        return { ...inputData, attempt, ok: false, feedback: reason, script: null };
      }
    },
  });
}

export function createScriptResultStep() {
  return createStep({
    id: 'script_result',
    description: 'Fail the run if no script attempt passed',
    inputSchema: ScriptLoopSchema,
    outputSchema: ScriptResultSchema,
    execute: async ({ inputData }) => {
      if (!inputData.ok || !inputData.script) {
        throw new StageError(
          'script',
          `no valid script after ${inputData.attempt} tries. Last problem: ${inputData.feedback ?? 'unknown'}`,
        );
      }
      return { ctx: inputData.ctx, parsed: inputData.parsed, script: inputData.script };
    },
  });
}
