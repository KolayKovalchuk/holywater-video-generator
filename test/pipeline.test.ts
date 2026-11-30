import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { audioLevelsDb, probeMedia } from '../src/media/index.ts';
import { createMockLlm, mockScriptResponder } from '../src/providers/llm/mock-llm.ts';
import { containsLine } from '../src/text/leak.ts';
import { LINE_PLACEHOLDER, parseLine } from '../src/text/line.ts';
import { type RunOutcome, reviewRun, startRun } from '../src/workflow/runs.ts';
import { mockDir, type Runtime } from '../src/workflow/runtime.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, REVIEW_OPTS, tempDir } from './helpers.ts';

const LINE = parseLine(IDEA_QUOTED).line;
const VIDEO_ENDPOINT = 'google/gemini-omni-flash/v1.2/text-to-video';

function words(n: number): string {
  const pool = [
    'the',
    'river',
    'keeps',
    'every',
    'secret',
    'we',
    'ever',
    'told',
    'it',
    'under',
    'cold',
    'stars',
  ];
  return Array.from({ length: n }, (_, i) => pool[i % pool.length]).join(' ');
}

describe('pipeline (mock providers)', () => {
  let dir: string;
  let rt: Runtime | undefined;
  beforeEach(async () => {
    dir = await tempDir('hw-pipe-');
  });
  afterEach(async () => {
    await rt?.close();
    rt = undefined;
    await cleanup(dir);
  });

  const stageRows = async (runId: string, stage: string) =>
    (await rt!.jobs.listByRun(runId)).filter((r) => r.stage === stage);

  // ---------- script ----------

  it('a quoted line never reaches the LLM; the LLM sees [LINE] instead', async () => {
    const llm = createMockLlm((req) => mockScriptResponder(req));
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect(llm.calls.length).toBe(1);
    for (const call of llm.calls) {
      expect(containsLine(`${call.system}\n${call.prompt}`, LINE)).toBe(false);
      expect(call.prompt).toContain(LINE_PLACEHOLDER);
      expect(call.prompt).not.toContain('partners');
    }
    // Nor does it reach a video prompt; and every video prompt asks for no dialogue.
    for (const row of await stageRows(out.runId, 'video')) {
      const prompt = String(JSON.parse(row.input_json!).prompt);
      expect(containsLine(prompt, LINE)).toBe(false);
      expect(prompt).toMatch(/No dialogue/);
    }
  });

  // ---------- script, no quotes (ADR 0014) ----------

  const IDEA_NO_QUOTES = 'The old lighthouse keeper tells the storm she is not afraid of it anymore.';

  it('an idea without quotes is spoken whole, and the LLM sees it', async () => {
    const llm = createMockLlm((req) => mockScriptResponder(req));
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_NO_QUOTES, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.prompt).toContain(`<idea>${IDEA_NO_QUOTES}</idea>`);
    expect(llm.calls[0]!.system).toMatch(/The idea is itself the spoken line/);
    expect(`${llm.calls[0]!.system}${llm.calls[0]!.prompt}`).not.toContain(LINE_PLACEHOLDER);
    const tts = await stageRows(out.runId, 'tts');
    expect(JSON.parse(tts[0]!.input_json!).text).toBe(IDEA_NO_QUOTES);
  });

  it('without quotes, the pictures follow the idea but a video prompt never holds the whole line', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_NO_QUOTES, REVIEW_OPTS);
    expect(out.status).toBe('done');
    const video = await stageRows(out.runId, 'video');
    expect(video.length).toBeGreaterThan(0);
    for (const row of video) {
      const prompt = String(JSON.parse(row.input_json!).prompt);
      expect(prompt).toContain('lighthouse keeper');
      expect(containsLine(prompt, IDEA_NO_QUOTES)).toBe(false);
      expect(prompt).toMatch(/No dialogue/);
    }
  });

  it('without quotes, an output that copies the whole idea is rejected, whatever its case and punctuation', async () => {
    const copy = IDEA_NO_QUOTES.toUpperCase().replace('.', '!');
    const llm = createMockLlm((req, call) => {
      const good = mockScriptResponder(req) as { characterAndSetting: string; shots: { prompt: string }[] };
      return call === 1 ? { ...good, shots: [{ prompt: `Wide shot. ${copy}` }, good.shots[1]] } : good;
    });
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_NO_QUOTES, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.prompt).toMatch(/contains the words of the spoken line/);
  });

  it('without quotes, an LLM that always copies the idea fails the run before any paid media', async () => {
    const llm = createMockLlm((req) => {
      const good = mockScriptResponder(req) as { characterAndSetting: string };
      return { ...good, characterAndSetting: `A dark coast. ${IDEA_NO_QUOTES}` };
    });
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_NO_QUOTES, REVIEW_OPTS);
    expect(out.status).toBe('failed');
    if (out.status === 'failed') expect(out.error).toMatch(/contains the words of the spoken line/);
    expect(await stageRows(out.runId, 'script')).toHaveLength(3);
    expect(await stageRows(out.runId, 'tts')).toHaveLength(0);
  });

  it('with quotes, the system prompt still says that the line is hidden', async () => {
    const llm = createMockLlm((req) => mockScriptResponder(req));
    rt = await mockRuntime(dir, { llm });
    await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(llm.calls[0]!.system).toMatch(/You never see that line/);
    expect(llm.calls[0]!.system).not.toMatch(/The idea is itself the spoken line/);
  });

  it('invalid LLM output is retried with the validation error as feedback', async () => {
    const llm = createMockLlm((req, call) => {
      const good = mockScriptResponder(req) as { characterAndSetting: string; shots: unknown[] };
      return call === 1 ? { ...good, shots: good.shots.slice(0, 1) } : good;
    });
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.prompt).toMatch(/rejected: "shots" must have exactly 2 items/);
    expect((await stageRows(out.runId, 'script')).map((r) => r.attempt)).toEqual([1, 2]);
  });

  it('fails the run after SCRIPT_MAX_ATTEMPTS invalid outputs, before any paid media', async () => {
    const llm = createMockLlm(() => ({ characterAndSetting: 'x', shots: 'not an array' }));
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('failed');
    if (out.status === 'failed') expect(out.error).toMatch(/\[script\] no valid script after 3 tries/);
    expect(await stageRows(out.runId, 'script')).toHaveLength(3);
    expect(await stageRows(out.runId, 'tts')).toHaveLength(0);
  });

  it('an attempt whose output contains the line fails', async () => {
    const llm = createMockLlm((req, call) => {
      const good = mockScriptResponder(req) as { characterAndSetting: string; shots: { prompt: string }[] };
      return call === 1 ? { ...good, shots: [{ prompt: `He says: ${LINE}` }, good.shots[1]] } : good;
    });
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect(llm.calls[1]!.prompt).toMatch(/contains the words of the spoken line/);
  });

  // ---------- tts + verify_audio ----------

  it('a mismatch makes a new take; a match passes; every verdict is recorded', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop' } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    if (out.status === 'done') expect(out.output.label).toBe('STT-verified');
    expect(await stageRows(out.runId, 'tts')).toHaveLength(2);
    const decisions = await rt.decisions.listByRun(out.runId);
    expect(decisions.map((d) => [d.take_attempt, d.decided_by, d.decision])).toEqual([
      [1, 'stt', 'mismatch'],
      [2, 'stt', 'pass'],
    ]);
    expect(JSON.parse(decisions[0]!.diff_json!).text).toContain('[-were-]');
  });

  it('a TTS job that fal reports failed counts as a failed try; the next take is made', async () => {
    rt = await mockRuntime(dir, { faults: { failJobs: { 'fal-ai/minimax/speech-02-hd': [1] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect((await stageRows(out.runId, 'tts')).map((r) => r.status)).toEqual(['failed', 'done']);
  });

  it('an STT job that fal reports failed leaves the take unverified; the next take is checked', async () => {
    rt = await mockRuntime(dir, {
      faults: { failJobs: { 'fal-ai/elevenlabs/speech-to-text/scribe-v2': [1] } },
    });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect((await stageRows(out.runId, 'verify_audio')).map((r) => r.status)).toEqual(['failed', 'done']);
    const decisions = await rt.decisions.listByRun(out.runId);
    expect(decisions.map((d) => d.decision)).toEqual(['mismatch', 'pass']);
  });

  it('the STT request never contains the line', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    const stt = await stageRows(out.runId, 'verify_audio');
    for (const row of stt) {
      expect(containsLine(row.input_json!, LINE)).toBe(false);
      expect(row.input_json).not.toMatch(/partners|Jack/);
    }
    // What the fake fal queue actually received.
    const jobsDir = path.join(mockDir(rt.config), 'jobs');
    for (const f of (await readdir(jobsDir)).filter((n) => n.endsWith('.json'))) {
      const job = JSON.parse(await readFile(path.join(jobsDir, f), 'utf8'));
      if (String(job.endpointId).includes('speech-to-text'))
        expect(JSON.stringify(job.input)).not.toMatch(/partners/);
    }
  });

  it('at the verify cap the run suspends with the best take; approve finishes it as human-verified', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'swap' } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('suspended');
    if (out.status !== 'suspended') return;
    expect(out.review.line).toBe(LINE);
    expect(out.review.take.edits).toBe(1);
    expect(existsSync(out.review.take.audioPath)).toBe(true);
    expect(await stageRows(out.runId, 'video')).toHaveLength(0);

    const done = await reviewRun(rt, out.runId, { decision: 'approve', note: 'sounds right' });
    expect(done.status).toBe('done');
    if (done.status === 'done') expect(done.output.label).toBe('human-verified');
    const human = (await rt.decisions.listByRun(out.runId)).filter((d) => d.decided_by === 'human');
    expect(human.map((d) => [d.decision, d.note])).toEqual([['approve', 'sounds right']]);
  });

  it('review "regenerate" runs another automatic round of N tries', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('suspended');
    const done = await reviewRun(rt, out.runId, { decision: 'regenerate' });
    expect(done.status).toBe('done');
    if (done.status === 'done') expect(done.output.label).toBe('STT-verified');
    expect(await stageRows(out.runId, 'tts')).toHaveLength(3);
  });

  it('review "fail" ends the run with the diff report', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const failed = await reviewRun(rt, out.runId, { decision: 'fail', note: 'word missing' });
    expect(failed.status).toBe('failed');
    if (failed.status === 'failed') expect(failed.error).toMatch(/\[verify_audio\] no take matched/);
  });

  it('with --no-review the cap fails the run with the diff, and never suspends', async () => {
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'add' } } });
    const out = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out.status).toBe('failed');
    if (out.status === 'failed') {
      expect(out.error).toMatch(/no take matched the line after 2 tries/);
      expect(out.error).toMatch(/take 1: 1 word edit\(s\)/);
    }
  });

  it('a voiceover over 30 s fails the run before any video is generated', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, `A narrator says "${words(82)}."`, REVIEW_OPTS);
    expect(out.status).toBe('failed');
    if (out.status === 'failed') expect(out.error).toMatch(/over the 30 s limit/);
    expect(await stageRows(out.runId, 'video')).toHaveLength(0);
  });

  // ---------- video + qc_video ----------

  it('a line over 15 s gets 2 shots, and the final video covers the voiceover', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, `A narrator says "${words(45)}."`, REVIEW_OPTS);
    expect(out.status).toBe('done');
    if (out.status !== 'done') return;
    expect(out.output.shotCount).toBe(2);
    expect(out.output.durationS).toBeGreaterThan(15);
    expect(out.output.durationS).toBeLessThanOrEqual(30);
    expect((await stageRows(out.runId, 'video')).map((r) => r.shot_index).sort()).toEqual([0, 1]);
  });

  it('a failed shot regenerates alone', async () => {
    rt = await mockRuntime(dir, { faults: { failJobs: { [VIDEO_ENDPOINT]: [1] } } });
    const out = await startRun(rt, `A narrator says "${words(45)}."`, REVIEW_OPTS);
    expect(out.status).toBe('done');
    const rows = await stageRows(out.runId, 'video');
    expect(rows).toHaveLength(3);
    const byShot = [0, 1].map((k) => rows.filter((r) => r.shot_index === k).map((r) => r.status));
    expect(byShot.map((s) => s.length).sort()).toEqual([1, 2]);
    expect(byShot.flat().filter((s) => s === 'failed')).toHaveLength(1);
  });

  it('a shot that is not 9:16 fails qc_video and is regenerated', async () => {
    rt = await mockRuntime(dir, { faults: { wrongAspect: { [VIDEO_ENDPOINT]: [1] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('done');
    const rows = await stageRows(out.runId, 'video');
    expect(rows.map((r) => r.attempt)).toEqual([1, 2]);
  });

  it('a shot that fails every try fails the run after VIDEO_MAX_ATTEMPTS', async () => {
    rt = await mockRuntime(dir, { faults: { failJobs: { [VIDEO_ENDPOINT]: [1, 2, 3] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(out.status).toBe('failed');
    if (out.status === 'failed') expect(out.error).toMatch(/\[qc_video\] shot 1 failed after 3 tries/);
    expect(await stageRows(out.runId, 'video')).toHaveLength(3);
  });

  // ---------- verify_clip_audio (ADR 0016) ----------

  const STT_ENDPOINT = 'fal-ai/elevenlabs/speech-to-text/scribe-v2';
  const LONG_IDEA = `A narrator says "${words(45)}."`;
  /** Loudest sound near the end of the final video, where the voiceover is over. */
  const tailMaxDb = async (out: RunOutcome) => {
    if (out.status !== 'done') throw new Error(`run ${out.status}`);
    return (await audioLevelsDb(out.output.finalPath, out.output.durationS - 1.5, 1)).maxDb;
  };

  it('a clip with no words is checked once, and its sound is in the final video', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const rows = await stageRows(out.runId, 'verify_clip_audio');
    expect(rows.map((r) => [r.shot_index, r.attempt, r.status])).toEqual([[0, 1, 'done']]);
    expect(await tailMaxDb(out)).toBeGreaterThan(-40);
  });

  it('a clip with words loses its sound, and is not generated again', async () => {
    rt = await mockRuntime(dir, { faults: { clipSpeech: { [VIDEO_ENDPOINT]: { '1': 'hello' } } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(await stageRows(out.runId, 'video')).toHaveLength(1);
    expect(await stageRows(out.runId, 'verify_clip_audio')).toHaveLength(1);
    expect(await tailMaxDb(out)).toBeLessThan(-60);
  });

  it('the same holds for the fallback STT model', async () => {
    rt = await mockRuntime(dir, {
      env: { STT_MODEL: 'whisper-large-v3' },
      faults: { clipSpeech: { [VIDEO_ENDPOINT]: { '1': 'hello' } } },
    });
    expect(await tailMaxDb(await startRun(rt, IDEA_QUOTED, REVIEW_OPTS))).toBeLessThan(-60);
    expect(await tailMaxDb(await startRun(rt, IDEA_QUOTED, REVIEW_OPTS))).toBeGreaterThan(-40);
  });

  it('a transcript with audio events only is not speech', async () => {
    rt = await mockRuntime(dir, {
      faults: { clipSpeech: { [VIDEO_ENDPOINT]: { '1': '(thunder rumbles) [rain] ...' } } },
    });
    expect(await tailMaxDb(await startRun(rt, IDEA_QUOTED, REVIEW_OPTS))).toBeGreaterThan(-40);
  });

  it('when the check gives no verdict, the sound is left out and the run finishes', async () => {
    // Job 1 of the STT endpoint is verify_audio, job 2 is the clip.
    rt = await mockRuntime(dir, { faults: { failJobs: { [STT_ENDPOINT]: [2] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect((await stageRows(out.runId, 'verify_clip_audio')).map((r) => r.status)).toEqual(['failed']);
    expect(await stageRows(out.runId, 'video')).toHaveLength(1);
    expect(await tailMaxDb(out)).toBeLessThan(-60);
  });

  it('a clip with no audio track is not sent to STT', async () => {
    rt = await mockRuntime(dir, { faults: { silentClip: { [VIDEO_ENDPOINT]: [1] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(await stageRows(out.runId, 'verify_clip_audio')).toHaveLength(0);
    expect(await tailMaxDb(out)).toBeLessThan(-60);
  });

  it('with 2 shots, only the one with words loses its sound', async () => {
    rt = await mockRuntime(dir, {
      env: { SHOT_CONCURRENCY: '1' },
      faults: { clipSpeech: { [VIDEO_ENDPOINT]: { '2': 'hello' } } },
    });
    const out = await startRun(rt, LONG_IDEA, REVIEW_OPTS);
    expect((await stageRows(out.runId, 'verify_clip_audio')).map((r) => r.shot_index).sort()).toEqual([0, 1]);
    if (out.status !== 'done') throw new Error(out.status);
    const half = out.output.durationS / 2;
    const clipTone = async (at: number) =>
      (await audioLevelsDb(out.output.finalPath, at, half - 2, 1000)).meanDb;
    expect((await clipTone(1)) - (await clipTone(half + 1))).toBeGreaterThan(15);
  });

  it('a regenerated clip is checked under the attempt that was accepted', async () => {
    rt = await mockRuntime(dir, { faults: { wrongAspect: { [VIDEO_ENDPOINT]: [1] } } });
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect((await stageRows(out.runId, 'verify_clip_audio')).map((r) => r.attempt)).toEqual([2]);
  });

  it('the clip STT request never contains the line, and the clip is sent as an uploaded mp3', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const [video] = await stageRows(out.runId, 'video');
    const [row] = await stageRows(out.runId, 'verify_clip_audio');
    expect(containsLine(row!.input_json!, LINE)).toBe(false);
    const settings = { language_code: 'en', tag_audio_events: false, diarize: false };
    // The row keeps the clip's URL, which stays the same when a resume uploads the mp3 again.
    const clipUrl = JSON.parse(video!.output_json!).videoUrl;
    expect(JSON.parse(row!.input_json!)).toEqual({ audio_url: clipUrl, ...settings });
    // What was really sent.
    const job = path.join(mockDir(rt.config), 'jobs', `${row!.request_id}.json`);
    const sent = JSON.parse(await readFile(job, 'utf8')).input;
    expect(sent).toEqual({ audio_url: expect.stringMatching(/\/upload-.*\.mp3$/), ...settings });
    const info = await probeMedia(fileURLToPath(sent.audio_url));
    const clip = await probeMedia(fileURLToPath(clipUrl));
    expect(info.videoStreams).toBe(0);
    expect(Math.abs(info.durationS - clip.durationS)).toBeLessThan(0.2);
  });

  it('the video prompt asks for ambient sound only', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    const [video] = await stageRows(out.runId, 'video');
    expect(JSON.parse(video!.input_json!).prompt).toMatch(/ambient sound.*No voices.*singing or music/);
  });

  // ---------- assemble ----------

  it('new sound levels with --reuse-generations remix a video without a new paid job', async () => {
    rt = await mockRuntime(dir);
    const first = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    await rt.close();
    rt = await mockRuntime(dir, { env: { BACKGROUND_LUFS: '-40' } });
    const second = await startRun(rt, IDEA_QUOTED, { ...REVIEW_OPTS, reuseGenerations: true });
    expect((await rt.jobs.listByRun(second.runId)).every((r) => r.reused_from)).toBe(true);
    expect((await tailMaxDb(first)) - (await tailMaxDb(second))).toBeCloseTo(16, 0);
  });

  it('--no-subtitles skips the burn-in', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, IDEA_QUOTED, { ...REVIEW_OPTS, subtitles: false });
    expect(out.status).toBe('done');
    if (out.status !== 'done') return;
    expect(out.output.subtitles).toBe(false);
    expect(existsSync(path.join(path.dirname(out.output.finalPath), 'work', 'subtitles.ass'))).toBe(false);
  });

  it('writes subtitles from the line text, not the transcript', async () => {
    rt = await mockRuntime(dir);
    const out = await startRun(rt, 'She looks up and says "I am 25 years old, Mr. Hale."', REVIEW_OPTS);
    expect(out.status).toBe('done');
    if (out.status !== 'done') return;
    const ass = await readFile(
      path.join(path.dirname(out.output.finalPath), 'work', 'subtitles.ass'),
      'utf8',
    );
    const text = ass
      .split('\n')
      .filter((l) => l.startsWith('Dialogue:'))
      .map((l) => l.split(',').slice(9).join(','))
      .join(' ');
    expect(text).toBe('I am 25 years old, Mr. Hale.');
  });
});
