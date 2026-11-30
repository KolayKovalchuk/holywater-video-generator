import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXIT, finishRun } from '../src/cli/common.ts';
import { InputError } from '../src/core/errors.ts';
import { createMockLlm, mockScriptResponder } from '../src/providers/llm/mock-llm.ts';
import { runReport, saveReport } from '../src/report/run-report.ts';
import { resumeRun, reviewRun, startRun } from '../src/workflow/runs.ts';
import type { Runtime } from '../src/workflow/runtime.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, REVIEW_OPTS, tempDir } from './helpers.ts';

const VIDEO = 'google/gemini-omni-flash/v1.2/text-to-video';
const STT = 'fal-ai/elevenlabs/speech-to-text/scribe-v2';
const LONG_IDEA = `A narrator says "${Array.from({ length: 45 }, (_, i) => ['the', 'cold', 'river', 'keeps', 'every', 'old', 'secret'][i % 7]).join(' ')}."`;

describe('pnpm report', () => {
  let dir: string;
  let rt: Runtime | undefined;
  beforeEach(async () => {
    dir = await tempDir('hw-report-');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rt?.close();
    rt = undefined;
    await cleanup(dir);
  });

  /** The lines of one section, up to the next heading. */
  const section = (report: string, title: string) => {
    const at = report.indexOf(`## ${title}`);
    if (at < 0) throw new Error(`no section ${title} in:\n${report}`);
    const rest = report.slice(at + 3);
    const end = rest.indexOf('\n## ');
    return end < 0 ? rest : rest.slice(0, end);
  };

  it('a done run: every stage, in pipeline order', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const report = await runReport(rt, out.runId);
    const titles = [...report.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(titles).toEqual([
      'ingest',
      'parse_line',
      'script',
      'tts and verify_audio',
      'plan_shots',
      'video, qc_video and verify_clip_audio',
      'assemble',
      'qc_final',
    ]);
    expect(report).toContain(`# Run ${out.runId}`);
    expect(report).toMatch(/Status: \*\*done\*\*.*STT-verified/);
    expect(report).toContain('mock providers');
    expect(section(report, 'parse_line')).toContain('We were never partners, Jack.');
    expect(section(report, 'parse_line')).toContain('[LINE]');
    expect(section(report, 'script')).toMatch(/try 1: done.*accepted/);
    expect(section(report, 'tts and verify_audio')).toMatch(/take 1.*audio\/take-1\.mp3/);
    expect(section(report, 'tts and verify_audio')).toMatch(/stt: pass/);
    expect(section(report, 'video, qc_video')).toMatch(/shot 1 try 1.*shots\/shot-1-try-1\.mp4/);
    expect(section(report, 'video, qc_video')).toMatch(/qc_video: ok/);
    expect(section(report, 'video, qc_video')).toMatch(/verify_clip_audio: .*sound used/);
    expect(section(report, 'qc_final')).toMatch(/\[ok\] 9:16/);
    expect(report).not.toMatch(/not reached/i);
  });

  it('is read-only: no new files and no new rows, and the same text twice', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const files = async () => {
      const names = await readdir(path.join(dir, out.runId), { recursive: true });
      return Promise.all(
        names.sort().map(async (n) => [n, (await stat(path.join(dir, out.runId, n))).mtimeMs]),
      );
    };
    const before = { files: await files(), jobs: await rt.jobs.listByRun(out.runId) };
    const first = await runReport(rt, out.runId);
    expect(await runReport(rt, out.runId)).toBe(first);
    expect({ files: await files(), jobs: await rt.jobs.listByRun(out.runId) }).toEqual(before);
  });

  it('a rejected script attempt shows why, although its row says done', async () => {
    const llm = createMockLlm((req, call) => {
      const good = mockScriptResponder(req) as { characterAndSetting: string; shots: unknown[] };
      return call === 1 ? { ...good, shots: good.shots.slice(0, 1) } : good;
    });
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const s = section(await runReport(rt, out.runId), 'script');
    expect(s).toMatch(/try 1: .*rejected: "shots" must have exactly 2 items/);
    expect(s).toMatch(/try 2: done.*accepted/);
  });

  it('a script that used up its tries shows the reason of the last one, and the retry command', async () => {
    rt = await mockRuntime(dir, {
      llm: createMockLlm((req) => {
        const good = mockScriptResponder(req) as { shots: unknown[] };
        return { ...good, shots: good.shots.slice(0, 1) };
      }),
    });
    const out = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
    const report = await runReport(rt, out.runId);
    expect(report).toMatch(/Status: \*\*failed\*\*/);
    expect(report).toContain(`pnpm resume ${out.runId} --retry`);
    expect(section(report, 'script')).toMatch(/try 3: .*rejected: "shots" must have exactly 2 items/);
    expect(section(report, 'tts and verify_audio')).toMatch(/not reached/i);
    expect(section(report, 'qc_final')).toMatch(/not reached/i);
  });

  it('a suspended run shows every take, then the human verdicts after the review', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const waiting = await runReport(rt, out.runId);
    expect(waiting).toMatch(/Status: \*\*suspended\*\*/);
    expect(waiting).toContain(`pnpm review ${out.runId}`);
    expect(section(waiting, 'tts and verify_audio').match(/stt: mismatch/g)).toHaveLength(2);
    expect(section(waiting, 'tts and verify_audio')).toContain('[-were-]');

    await reviewRun(rt, out.runId, { decision: 'approve', note: 'sounds right' });
    const done = await runReport(rt, out.runId);
    expect(done).toMatch(/Status: \*\*done\*\*.*human-verified/);
    expect(done).not.toMatch(/STT-verified/);
    expect(section(done, 'tts and verify_audio')).toMatch(/human: approve.*sounds right/);
  });

  it('a retry is one story: the takes of every round are there', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
    await resumeRun(rt, out.runId, { retry: true });
    const s = section(await runReport(rt, out.runId), 'tts and verify_audio');
    expect([...s.matchAll(/take (\d):/g)].map((m) => m[1])).toEqual(['1', '2', '3']);
  });

  it('each shot gets its own qc verdicts', async () => {
    rt = await mockRuntime(dir, {
      env: { SHOT_CONCURRENCY: '1' },
      faults: { wrongAspect: { [VIDEO]: [2] } },
    });
    const out = await startRun(rt, LONG_IDEA, REVIEW_OPTS);
    const s = section(await runReport(rt, out.runId), 'video, qc_video');
    const [one, two] = s.split('- shot 2 try 1');
    expect(one).not.toContain('not 9:16');
    expect(two).toMatch(/qc_video: failed: not 9:16/);
    expect(two).toMatch(/shot 2 try 2[\s\S]*qc_video: ok/);
  });

  it("a failed run does not put one shot's qc failures on the other shot", async () => {
    // Shot 2 fails every try. Its steps are then stored without an index in their keys.
    rt = await mockRuntime(dir, {
      env: { SHOT_CONCURRENCY: '1' },
      faults: { wrongAspect: { [VIDEO]: [2, 3, 4] } },
    });
    const out = await startRun(rt, LONG_IDEA, NO_REVIEW_OPTS);
    const report = await runReport(rt, out.runId);
    expect(report).toMatch(/Status: \*\*failed\*\*/);
    const [one, two] = section(report, 'video, qc_video').split('- shot 2 try 1');
    expect(one).toContain('- shot 1 try 1');
    expect(one).not.toContain('not 9:16');
    expect(two!.match(/qc_video: failed: not 9:16/g)).toHaveLength(3);
    expect(section(report, 'assemble')).toMatch(/not reached/i);
  });

  it('after a retry of the shots, each attempt keeps its own verdict', async () => {
    rt = await mockRuntime(dir, {
      env: { SHOT_CONCURRENCY: '1' },
      faults: { wrongAspect: { [VIDEO]: [2, 3, 4] } },
    });
    const out = await startRun(rt, LONG_IDEA, NO_REVIEW_OPTS);
    await resumeRun(rt, out.runId, { retry: true });
    const report = await runReport(rt, out.runId);
    expect(report).toMatch(/Status: \*\*done\*\*/);
    const [one, two] = section(report, 'video, qc_video').split('- shot 2 try 1');
    expect(one).toMatch(/shot 1 try 1[\s\S]*qc_video: ok/);
    expect(one).not.toContain('not 9:16');
    expect(two!.match(/qc_video: failed: not 9:16/g)).toHaveLength(3);
    expect(two).toMatch(/shot 2 try 4[\s\S]*qc_video: ok/);
  });

  it('a failed paid job shows its status and error, and no verdict of a later attempt', async () => {
    rt = await mockRuntime(dir, { faults: { failJobs: { [VIDEO]: [1] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const s = section(await runReport(rt, out.runId), 'video, qc_video');
    const [one, two] = s.split('- shot 1 try 2');
    expect(one).toMatch(/shot 1 try 1: failed.*injected/);
    expect(one).not.toContain('qc_video: ok');
    expect(one).not.toContain('  - verify_clip_audio');
    expect(two).toContain('qc_video: ok');
  });

  it("says why a clip's sound is left out", async () => {
    rt = await mockRuntime(dir, { faults: { clipSpeech: { [VIDEO]: { '1': 'hello' } } } });
    const words = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(section(await runReport(rt, words.runId), 'video, qc_video')).toMatch(
      /sound left out: words heard: `hello`/,
    );
    await rt.close();
    rt = await mockRuntime(`${dir}/b`, { faults: { failJobs: { [STT]: [2] } } });
    const none = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(section(await runReport(rt, none.runId), 'video, qc_video')).toMatch(/sound left out: no verdict/);
    await rt.close();
    rt = await mockRuntime(`${dir}/c`, { faults: { silentClip: { [VIDEO]: [1] } } });
    const silent = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(section(await runReport(rt, silent.runId), 'video, qc_video')).toMatch(/the clip has no audio/);
  });

  it('a reused result has no latency, and says so instead of showing one', async () => {
    rt = await mockRuntime(dir);
    await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const out = await startRun(rt, IDEA_QUOTED, { ...REVIEW_OPTS, reuseGenerations: true });
    expect(section(await runReport(rt, out.runId), 'tts and verify_audio')).toMatch(
      /take 1: done, reused from an earlier run/,
    );
  });

  it('an older snapshot without a newer field is reported, not crashed on or guessed', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    // The shot's steps are in a snapshot row of their own, under another run ID: change every row.
    await rt.db.execute(
      `UPDATE mastra_workflow_snapshot SET snapshot = jsonb(replace(json(snapshot), '"useSound":true', '"useSoundOld":true'))`,
    );
    const s = section(await runReport(rt, out.runId), 'video, qc_video');
    expect(s).not.toMatch(/sound used|sound left out/);
    expect(s).toMatch(/qc_video: ok/);
  });

  it('holds no absolute path, so a saved report can be shared', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(await runReport(rt, out.runId)).not.toContain(process.cwd());
  });

  it('an unknown run ID is bad input', async () => {
    rt = await mockRuntime(dir);
    await expect(runReport(rt, 'nope')).rejects.toThrow(InputError);
  });

  // ---------- report_<timestamp>.md ----------

  const saved = async (runId: string) =>
    (await readdir(path.join(dir, runId))).filter((n) => n.startsWith('report')).sort();
  const silence = () => {
    const printed: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      printed.push(String(s));
      return true;
    });
    return printed;
  };

  it('the file name is the UTC time it was made at, and the file is what pnpm report prints', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const file = await saveReport(rt, out.runId, new Date('2026-11-30T15:43:07.130Z'));
    expect(file).toBe(path.join(dir, out.runId, 'report_2026-11-30T15-43-07-130Z.md'));
    expect(await readFile(file, 'utf8')).toBe(await runReport(rt, out.runId));
  });

  it("a fresh report's name is not older than the run's last save", async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const file = await saveReport(rt, out.runId);
    const lastSaved = /Last saved: (\S+)/.exec(await readFile(file, 'utf8'))![1]!;
    const named = path.basename(file).slice('report_'.length, -'.md'.length);
    expect(named >= lastSaved.replace(/[:.]/g, '-')).toBe(true);
  });

  it('each command leaves its own report, and prints its path; earlier ones stay as they were', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const printed = silence();
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(await finishRun(rt, out)).toBe(EXIT.suspended);
    const [first] = await saved(out.runId);
    const before = await readFile(path.join(dir, out.runId, first!), 'utf8');
    expect(before).toMatch(/Status: \*\*suspended\*\*/);

    expect(await finishRun(rt, await reviewRun(rt, out.runId, { decision: 'approve' }))).toBe(EXIT.done);
    const files = await saved(out.runId);
    expect(files).toHaveLength(2);
    expect(files[0]).toBe(first);
    expect(await readFile(path.join(dir, out.runId, first!), 'utf8')).toBe(before);
    expect(await readFile(path.join(dir, out.runId, files[1]!), 'utf8')).toMatch(/Status: \*\*done\*\*/);
    for (const f of files) expect(printed.join('')).toContain(f);
  });

  it('a failed run gets a report too', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
    silence();
    const out = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(await finishRun(rt, out)).toBe(EXIT.failed);
    const [file] = await saved(out.runId);
    expect(await readFile(path.join(dir, out.runId, file!), 'utf8')).toMatch(/Status: \*\*failed\*\*/);
  });

  it('a report that can not be written does not change the outcome of the run', async () => {
    rt = await mockRuntime(dir);
    const printed = silence();
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const warn = vi.spyOn(rt.logger, 'warn');
    await rm(path.join(dir, out.runId), { recursive: true });
    await writeFile(path.join(dir, out.runId), 'a file where the folder should be');
    expect(await finishRun(rt, out)).toBe(EXIT.done);
    expect(printed.join('')).toContain('DONE');
    expect(printed.join('')).not.toContain('report:');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('report'), expect.anything());
  });
});
