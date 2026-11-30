import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { RunSettingsSchema } from '../config/config.ts';
import type { DecisionRow } from '../db/decisions.ts';
import type { JobRow } from '../db/jobs.ts';
import { runPaths } from '../workflow/paths.ts';
import { peekRun } from '../workflow/runs.ts';
import type { Runtime } from '../workflow/runtime.ts';
import {
  AssembledSchema,
  ParsedSchema,
  RunOutputSchema,
  ScriptLoopSchema,
  ScriptSchema,
  ShotStateSchema,
  TimelineSchema,
} from '../workflow/schemas.ts';
import { feedbackIn } from '../workflow/steps/script.ts';

/**
 * The whole flow of one run as Markdown, for `pnpm report`. It reads generation_jobs,
 * verify_decisions and the Mastra snapshot, never the traces (ADR 0017). `saveReport` writes it to
 * the run folder, for people only: no code reads a saved report.
 * A value that is not stored is left out, never worked out from something else.
 */

type Step = { status?: string; output?: unknown };

/** Only the fields shown, so a snapshot of an older version can still be read. */
const StoredShotSchema = ShotStateSchema.pick({
  shotIndex: true,
  attempt: true,
  ok: true,
  failures: true,
  info: true,
}).extend({ useSound: z.boolean().optional() });
type StoredShot = z.infer<typeof StoredShotSchema>;

const StoredDiffSchema = z.object({ edits: z.number(), text: z.string() });
const SttOutputSchema = z.object({ transcript: z.string() });

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
const code = (s: string) => `\`${oneLine(s).replaceAll('`', "'")}\``;
const seconds = (s: number) => `${s.toFixed(2)} s`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function read<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> | undefined {
  const r = schema.safeParse(value);
  return r.success ? r.data : undefined;
}

function readJson<T extends z.ZodType>(schema: T, json: string | null): z.infer<T> | undefined {
  try {
    return json === null ? undefined : read(schema, JSON.parse(json));
  } catch {
    return undefined;
  }
}

/** Status and latency of one paid attempt, as stored. */
function job(row: JobRow): string {
  const parts: string[] = [row.status];
  if (row.reused_from) parts.push('reused from an earlier run');
  else if (row.latency_ms !== null) parts.push(`${(row.latency_ms / 1000).toFixed(1)} s`);
  else if (row.status === 'done') parts.push('no latency stored');
  if (row.status !== 'done' && row.request_id) parts.push(`request_id ${code(row.request_id)}`);
  if (row.error) parts.push(oneLine(row.error));
  return parts.join(', ');
}

function verdict(d: DecisionRow): string {
  const diff = readJson(StoredDiffSchema, d.diff_json);
  const detail =
    diff && d.decision !== 'pass' ? `, ${plural(diff.edits, 'word edit')}: ${code(diff.text)}` : '';
  return `${d.decided_by}: ${d.decision}${detail}${d.note ? `, note: ${oneLine(d.note)}` : ''}`;
}

function scriptLines(rows: JobRow[], steps: Record<string, Step>): string[] {
  const loop = read(ScriptLoopSchema, steps.script?.output);
  const accepted = read(z.object({ script: ScriptSchema }), steps.script_result?.output);
  const out = rows.map((row, i) => {
    const head = `- try ${row.attempt}: ${job(row)}`;
    if (row.status !== 'done') return head; // the row has the error
    if (accepted && i === rows.length - 1) return `${head}, accepted`;
    // An answer can be valid for the provider and still break our rules. The reason is in the next
    // attempt's prompt, or for the last attempt in the loop's state.
    const next = rows[i + 1]?.input_json ?? null;
    const reason = next
      ? feedbackIn(readJson(z.object({ prompt: z.string() }), next)?.prompt ?? '')
      : loop?.attempt === row.attempt
        ? loop.feedback
        : null;
    return reason ? `${head}, rejected: ${oneLine(reason)}` : head;
  });
  if (accepted) {
    out.push(`- character and setting: ${oneLine(accepted.script.characterAndSetting)}`);
    out.push(...accepted.script.shots.map((s, i) => `- prompt ${i + 1}: ${oneLine(s.prompt)}`));
  }
  return out;
}

function takeLines(
  rows: JobRow[],
  sttRows: JobRow[],
  decisions: DecisionRow[],
  file: (p: string) => string,
  runDir: string,
): string[] {
  return rows.flatMap((row) => {
    const out = [`- take ${row.attempt}: ${job(row)}${file(runPaths.take(runDir, row.attempt))}`];
    const stt = sttRows.find((r) => r.attempt === row.attempt);
    if (stt) {
      const heard = readJson(SttOutputSchema, stt.output_json)?.transcript;
      out.push(`  - verify_audio: ${job(stt)}${heard === undefined ? '' : `, heard: ${code(heard)}`}`);
    }
    const verdicts = decisions.filter((d) => d.take_attempt === row.attempt);
    return [...out, ...verdicts.map((d) => `  - ${verdict(d)}`)];
  });
}

/** What the snapshot keeps of the shots. A failed or running loop has no index in its step keys. */
function storedShots(steps: Record<string, Step>): StoredShot[] {
  return Object.entries(steps)
    .filter(([id, s]) => /^shot(\[\d+\])?\./.test(id) && s.status === 'success')
    .map(([id, s]) => ({ id, shot: read(StoredShotSchema, s.output) }))
    .flatMap(({ id, shot }) =>
      // Only verify_clip_audio decides on the sound; before it, the field is just a start value.
      shot ? [id.endsWith('.verify_clip_audio') ? shot : { ...shot, useSound: undefined }] : [],
    );
}

function shotLines(
  rows: JobRow[],
  sttRows: JobRow[],
  steps: Record<string, Step>,
  file: (p: string) => string,
  runDir: string,
): string[] {
  const states = storedShots(steps);
  const sorted = [...rows].sort((a, b) => (a.shot_index ?? 0) - (b.shot_index ?? 0) || a.attempt - b.attempt);
  return sorted.flatMap((row) => {
    const k = row.shot_index ?? 0;
    const mine = states.filter((s) => s.shotIndex === k);
    const out = [
      `- shot ${k + 1} try ${row.attempt}: ${job(row)}${file(runPaths.shot(runDir, k, row.attempt))}`,
    ];
    const prefix = `try ${row.attempt}: `;
    const failure = mine.flatMap((s) => s.failures).find((f) => f.startsWith(prefix));
    const accepted = mine.find((s) => s.ok && s.attempt === row.attempt);
    if (failure) out.push(`  - qc_video: failed: ${oneLine(failure.slice(prefix.length))}`);
    else if (accepted) {
      const { info } = accepted;
      const size = info?.video ? `, ${info.video.width}x${info.video.height}` : '';
      out.push(`  - qc_video: ok${info ? `, ${seconds(info.durationS)}${size}` : ''}`);
    }
    const stt = sttRows.find((r) => r.shot_index === k && r.attempt === row.attempt);
    const useSound = mine.find(
      (s) => s.ok && s.attempt === row.attempt && s.useSound !== undefined,
    )?.useSound;
    const heard = readJson(SttOutputSchema, stt?.output_json ?? null)?.transcript;
    const parts: string[] = stt ? [job(stt)] : [];
    if (useSound === true) parts.push('sound used');
    else if (useSound === false) {
      if (accepted?.info && !accepted.info.audio) parts.push('the clip has no audio');
      else if (stt?.status === 'done') parts.push('sound left out: words heard');
      else parts.push('sound left out: no verdict');
    }
    let line = parts.join(', ');
    if (heard) line += useSound === false ? `: ${code(heard)}` : `, heard: ${code(heard)}`;
    if (line) out.push(`  - verify_clip_audio: ${line}`);
    return out;
  });
}

/** Where the run's files are: the folder `ingest` made, or the configured one if it got no further. */
function runDirOf(rt: Runtime, runId: string, steps: Record<string, Step>): string {
  return (
    read(z.object({ runDir: z.string() }), steps.ingest?.output)?.runDir ??
    runPaths.dir(rt.config.runsDir, runId)
  );
}

/**
 * Writes report_<time>.md to the run folder and returns its path. The time is taken before the
 * database is read, so anything that changed after it may be missing from the file.
 */
export async function saveReport(rt: Runtime, runId: string, at = new Date()): Promise<string> {
  const report = await runReport(rt, runId);
  const state = await rt.workflow.getWorkflowRunById(runId);
  const runDir = runDirOf(rt, runId, (state?.steps ?? {}) as Record<string, Step>);
  const file = runPaths.report(runDir, at);
  await mkdir(runDir, { recursive: true });
  await writeFile(file, report);
  return file;
}

export async function runReport(rt: Runtime, runId: string): Promise<string> {
  const outcome = await peekRun(rt, runId);
  const state = await rt.workflow.getWorkflowRunById(runId);
  const steps = (state?.steps ?? {}) as Record<string, Step>;
  const payload = state?.payload as { idea?: string; settings?: unknown } | undefined;
  const settings = read(
    RunSettingsSchema.pick({ llm: true, tts: true, stt: true, video: true, providerMode: true }),
    payload?.settings,
  );
  const rows = await rt.jobs.listByRun(runId);
  const decisions = await rt.decisions.listByRun(runId);
  const stage = (s: string) => rows.filter((r) => r.stage === s);

  const runDir = runDirOf(rt, runId, steps);
  const file = (p: string) => (existsSync(p) ? `, ${code(path.relative(runDir, p))}` : '');
  const cwd = process.cwd() + path.sep;

  const out: string[] = [`# Run ${runId}`, ''];
  if (outcome.status === 'done') {
    const o = outcome.output;
    out.push(
      `- Status: **done**, ${seconds(o.durationS)}, ${o.width}x${o.height}, ${plural(o.shotCount, 'shot')}, ` +
        `${o.label}, ${o.subtitles ? 'subtitles burned in' : 'no subtitles'}`,
    );
  } else if (outcome.status === 'suspended') {
    out.push('- Status: **suspended** for a review of the voiceover');
    out.push(`- Next: ${code(`pnpm review ${runId}`)}`);
  } else if (outcome.status === 'failed') {
    out.push('- Status: **failed**');
    if (outcome.next === 'none') out.push('- Next: a new run; resuming would fail the same way');
    else {
      const flag = outcome.next === 'retry' ? ' --retry' : '';
      out.push(`- Next: ${code(`pnpm resume ${runId}${flag}`)}`);
    }
  } else {
    out.push('- Status: **running or interrupted** (the database does not say which)');
    out.push(`- Next: if no process is running it, ${code(`pnpm resume ${runId}`)}`);
  }
  if (state?.createdAt) out.push(`- Started: ${new Date(state.createdAt).toISOString()}`);
  if (state?.updatedAt) out.push(`- Last saved: ${new Date(state.updatedAt).toISOString()}`);
  out.push(`- Folder: ${code(path.relative(process.cwd(), runDir) || '.')}`);
  if (settings) {
    out.push(
      `- Models (${settings.providerMode} providers): LLM ${code(settings.llm.model)}, TTS ${code(settings.tts.model)}, ` +
        `STT ${code(settings.stt.model)}, video ${code(settings.video.model)} at ${settings.video.resolution}`,
    );
  }
  if (outcome.status === 'failed') {
    out.push('', '```', outcome.error.replaceAll(cwd, ''), '```');
  }

  /** One stage. With nothing stored, it says how far the step got. */
  const section = (title: string, stepIds: string[], lines: string[]) => {
    out.push('', `## ${title}`, '');
    if (lines.length) out.push(...lines);
    else {
      const status = stepIds.map((id) => steps[id]?.status).filter(Boolean);
      if (status.length === 0) out.push('Not reached.');
      else if (status.includes('failed')) out.push('Failed: the error is at the top.');
      else if (status.includes('success')) out.push('Done, but its stored output has an older format.');
      else out.push('Started, no result yet.');
    }
  };

  section('ingest', ['ingest'], payload?.idea ? [`- idea: ${oneLine(payload.idea)}`] : []);

  const parsed = read(z.object({ parsed: ParsedSchema }), steps.parse_line?.output)?.parsed;
  section(
    'parse_line',
    ['parse_line'],
    parsed
      ? [
          `- line (${parsed.quoted ? 'the quoted text' : 'no quotes, so the whole idea'}): ${oneLine(parsed.line)}`,
          ...(parsed.quoted ? [`- masked idea: ${code(parsed.maskedIdea)}`] : []),
        ]
      : [],
  );

  section('script', ['script', 'script_result'], scriptLines(stage('script'), steps));

  section(
    'tts and verify_audio',
    ['voiceover-round', 'voiceover_result'],
    takeLines(stage('tts'), stage('verify_audio'), decisions, file, runDir),
  );

  const timeline = read(
    z.array(z.object({ timeline: TimelineSchema, requestS: z.number() })),
    steps.plan_shots?.output,
  );
  const plan = timeline?.[0];
  section(
    'plan_shots',
    ['plan_shots'],
    plan
      ? [
          `- video ${seconds(plan.timeline.totalS)}: voiceover ${seconds(plan.timeline.audioS)}, starting at ${seconds(plan.timeline.leadInS)}`,
          `- ${plural(plan.timeline.shotCount, 'shot')}, ${plan.requestS} s requested per shot`,
        ]
      : [],
  );

  section(
    'video, qc_video and verify_clip_audio',
    ['shot'],
    shotLines(stage('video'), stage('verify_clip_audio'), steps, file, runDir),
  );

  const assembled = read(
    AssembledSchema.pick({ finalPath: true, subtitles: true, label: true }),
    steps.assemble?.output,
  );
  section(
    'assemble',
    ['assemble'],
    assembled
      ? [
          `- ${code(path.relative(runDir, assembled.finalPath))}, ${assembled.label}, ${assembled.subtitles ? 'subtitles burned in' : 'no subtitles'}`,
        ]
      : [],
  );

  const checks = read(RunOutputSchema.pick({ checks: true }), steps.qc_final?.output)?.checks ?? [];
  section(
    'qc_final',
    ['qc_final'],
    checks.map((c) => `- [${c.ok ? 'ok' : 'FAIL'}] ${c.name}: ${c.detail}`),
  );

  return `${out.join('\n')}\n`;
}
