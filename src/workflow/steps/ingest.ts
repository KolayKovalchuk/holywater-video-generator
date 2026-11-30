import { mkdir } from 'node:fs/promises';
import { createStep } from '@mastra/core/workflows';
import { StageError } from '../../core/errors.ts';
import { sha256 } from '../../core/hash.ts';
import { countSentences, parseLine } from '../../text/line.ts';
import { normaliseText } from '../../text/normalise.ts';
import type { PipelineDeps } from '../deps.ts';
import { runPaths } from '../paths.ts';
import { IngestOutputSchema, RunInputSchema, ScriptLoopSchema } from '../schemas.ts';

export const MAX_IDEA_SENTENCES = 3;
export const MAX_IDEA_CHARS = 1_000;

/** Throws a readable message when the idea is not a 1–3 sentence text. The CLI runs it before starting. */
export function validateIdea(idea: string): string | null {
  const text = idea.trim();
  if (text.length === 0) return 'The idea is empty.';
  if (text.length > MAX_IDEA_CHARS)
    return `The idea is ${text.length} characters; keep it under ${MAX_IDEA_CHARS}.`;
  const sentences = countSentences(text);
  if (sentences > MAX_IDEA_SENTENCES) {
    return `The idea has ${sentences} sentences; it must have 1–${MAX_IDEA_SENTENCES}.`;
  }
  const { line } = parseLine(text);
  if (line.length === 0) return 'The quoted line is empty.';
  if (normaliseText(line).length === 0) return `The line has no words to speak: ${line}`;
  return null;
}

/** ingest (deterministic): checks the idea, fixes the run ID and creates the run folder. */
export function createIngestStep(deps: PipelineDeps) {
  return createStep({
    id: 'ingest',
    description: 'Check the idea (1–3 sentences) and create the run folder',
    inputSchema: RunInputSchema,
    outputSchema: IngestOutputSchema,
    execute: async ({ inputData, runId }) => {
      const problem = validateIdea(inputData.idea);
      if (problem) throw new StageError('ingest', problem);
      const runDir = runPaths.dir(deps.runsDir, runId);
      await mkdir(runDir, { recursive: true });
      deps.logger.info('ingest: run folder ready', { runId, dir: runDir });
      return {
        runId,
        runDir,
        idea: inputData.idea.trim(),
        ideaHash: sha256(inputData.idea.trim()),
        settings: inputData.settings,
      };
    },
  });
}

/** parse_line (deterministic, ADR 0001): the quoted text, else the whole input. */
export function createParseLineStep(deps: PipelineDeps) {
  return createStep({
    id: 'parse_line',
    description: 'Find the spoken line by regex and mask it in the idea',
    inputSchema: IngestOutputSchema,
    outputSchema: ScriptLoopSchema,
    execute: async ({ inputData }) => {
      const parsed = parseLine(inputData.idea);
      if (!parsed.line) throw new StageError('parse_line', 'The spoken line is empty.');
      deps.logger.info('parse_line: line found', {
        quoted: parsed.quoted,
        words: parsed.line.split(/\s+/).length,
      });
      return {
        ctx: inputData,
        parsed: { line: parsed.line, maskedIdea: parsed.maskedIdea, quoted: parsed.quoted },
        attempt: 0,
        maxAttempts: inputData.settings.caps.scriptMaxAttempts,
        ok: false,
        feedback: null,
        script: null,
      };
    },
  });
}
