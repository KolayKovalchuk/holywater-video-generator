import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { StageError } from '../../core/errors.ts';
import { round } from '../../core/time.ts';
import { assembleFinal, buildAss, probeMedia, streamDurationS } from '../../media/index.ts';
import { buildCues } from '../../text/subtitle-timing.ts';
import type { PipelineDeps } from '../deps.ts';
import { runPaths } from '../paths.ts';
import {
  type Assembled,
  AssembledSchema,
  type QcCheckSchema,
  RunOutputSchema,
  ShotDoneSchema,
  VerifiedTakeSchema,
} from '../schemas.ts';

/**
 * assemble (FFmpeg, ADR 0012, 0013, 0016): re-encode and join the shots, put the verified take over
 * the shots' own sound, burn in subtitles (text from the line, timing from the take's STT words).
 * qc_final: probe checks on final.mp4 only; no paid call, no regeneration; a failed check fails the run.
 */

export function createAssembleStep(deps: PipelineDeps) {
  return createStep({
    id: 'assemble',
    description: 'Join the shots, mix in the verified voiceover, burn in subtitles',
    inputSchema: z.array(ShotDoneSchema),
    outputSchema: AssembledSchema,
    execute: async ({ inputData, getStepResultAsync }) => {
      const verified = VerifiedTakeSchema.parse(await getStepResultAsync('voiceover_result'));
      const { ctx, take, line } = verified;
      const shots = [...inputData].sort((a, b) => a.shotIndex - b.shotIndex);
      const timeline = shots[0]?.timeline;
      if (!timeline) throw new StageError('assemble', 'no shots');
      const { output, options } = { output: ctx.settings.output, options: ctx.settings.options };

      let subtitlesPath: string | undefined;
      if (options.subtitles) {
        subtitlesPath = runPaths.subtitles(ctx.runDir);
        const cues = buildCues(line, take.words, {
          leadInS: timeline.leadInS,
          pauses: timeline.pauses ?? [],
        });
        await mkdir(path.dirname(subtitlesPath), { recursive: true });
        await writeFile(subtitlesPath, buildAss(cues, { width: output.width, height: output.height }));
      }
      const finalPath = runPaths.final(ctx.runDir);
      await assembleFinal({
        shots: shots.map((s) => ({ path: s.file, durationS: s.plannedS, useSound: s.useSound })),
        voicePath: take.audioPath,
        voiceDurationS: take.durationS,
        leadInS: timeline.leadInS,
        pauses: timeline.pauses,
        totalS: timeline.totalS,
        levels: ctx.settings.audio,
        subtitlesPath,
        width: output.width,
        height: output.height,
        fps: output.fps,
        out: finalPath,
      });
      deps.logger.info('assemble: final.mp4 written', { path: finalPath, total_s: timeline.totalS });
      return { ctx, finalPath, timeline, take, label: verified.label, subtitles: Boolean(subtitlesPath) };
    },
  });
}

type Check = z.infer<typeof QcCheckSchema>;

/** The checks of ADR 0013, on a probe of the final file. Exported for `pnpm smoke`. */
export async function finalChecks(
  a: Pick<Assembled, 'finalPath' | 'timeline' | 'take' | 'ctx'>,
): Promise<Check[]> {
  const { timing, output } = a.ctx.settings;
  const tol = timing.durationToleranceS;
  const info = await probeMedia(a.finalPath);
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  add(
    'length 8–30 s',
    info.durationS >= timing.minVideoS - tol && info.durationS <= timing.maxVideoS + tol,
    `${info.durationS.toFixed(2)} s`,
  );
  const ratio = info.video ? info.video.width / info.video.height : 0;
  add(
    '9:16',
    Boolean(info.video) && Math.abs(ratio - 9 / 16) <= timing.aspectTolerance,
    info.video ? `${info.video.width}x${info.video.height}` : 'no video',
  );
  add('video stream', info.videoStreams === 1, `${info.videoStreams} video stream(s)`);
  add('audio stream', info.audioStreams === 1, `${info.audioStreams} audio stream(s)`);
  add(
    'output size',
    info.video?.width === output.width && info.video?.height === output.height,
    info.video ? `${info.video.width}x${info.video.height}` : 'no video',
  );
  const pausesS = (a.timeline.pauses ?? []).reduce((s, p) => s + p.durationS, 0);
  const needed = a.timeline.leadInS + a.take.durationS + pausesS;
  if (info.audioStreams > 0) {
    const audioS = await streamDurationS(a.finalPath, 'audio');
    add(
      'audio covers the take',
      audioS + tol >= needed,
      `audio ${audioS.toFixed(2)} s, take ends at ${needed.toFixed(2)} s`,
    );
  }
  if (info.videoStreams > 0) {
    const videoS = await streamDurationS(a.finalPath, 'video');
    add(
      'video covers the take',
      videoS + tol >= needed,
      `video ${videoS.toFixed(2)} s, take ends at ${needed.toFixed(2)} s`,
    );
  }
  return checks;
}

export function createQcFinalStep(deps: PipelineDeps) {
  return createStep({
    id: 'qc_final',
    description: 'Probe the final file: 8–30 s, 9:16, streams, nothing cut off',
    inputSchema: AssembledSchema,
    outputSchema: RunOutputSchema,
    execute: async ({ inputData }) => {
      const a = inputData;
      const checks = await finalChecks(a);
      const failed = checks.filter((c) => !c.ok);
      if (failed.length > 0) {
        throw new StageError(
          'qc_final',
          `final.mp4 failed ${failed.length} check(s):\n${checks.map((c) => `  [${c.ok ? 'ok' : 'FAIL'}] ${c.name}: ${c.detail}`).join('\n')}`,
        );
      }
      const info = await probeMedia(a.finalPath);
      deps.logger.info('qc_final: all checks passed', { duration_s: round(info.durationS, 2) });
      return {
        runId: a.ctx.runId,
        finalPath: a.finalPath,
        durationS: round(info.durationS, 3),
        width: info.video?.width ?? 0,
        height: info.video?.height ?? 0,
        shotCount: a.timeline.shotCount,
        label: a.label,
        subtitles: a.subtitles,
        checks,
      };
    },
  });
}
