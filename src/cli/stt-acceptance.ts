import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { silentLogger } from '../core/logger.ts';
import { generateOnceQueued } from '../generation/generate-once.ts';
import { STT_MODELS } from '../providers/stt/registry.ts';
import { renderDiff, verbatimDiff } from '../text/diff.ts';
import { EXIT, loadCliConfig, openRuntime, preflight, runCli } from './common.ts';

/**
 * STT acceptance check (ADR 0010). TTS reads altered versions of test lines (one word removed,
 * one word swapped); each STT model must report a mismatch against the original line. Any pass is
 * a false pass, which blocks that STT model. Correct takes of lines with numbers, names and odd
 * punctuation must pass; a failure there is a false failure to fix in the normaliser.
 * Writes evals/stt-acceptance.md. Paid: about $0.05 at list prices.
 */

type Case = { id: string; kind: 'correct' | 'dropped' | 'swapped'; line: string; spoken: string };

const BASE = [
  { id: 'numbers', line: 'Twenty-five thousand dollars, by 9:30 tomorrow, or the deal is off.' },
  { id: 'digits', line: 'Room 214, bed 3. She has been asleep for 48 hours.' },
  { id: 'names', line: 'Niamh would have hated this, Aleksander.' },
  { id: 'punctuation', line: 'Wait — what?! No... no, no, no!' },
  { id: 'plain', line: 'I will never forgive you for what you did to my brother.' },
];

const CASES: Case[] = [
  ...BASE.map((b) => ({ id: b.id, kind: 'correct' as const, line: b.line, spoken: b.line })),
  {
    id: 'plain',
    kind: 'dropped',
    line: BASE[4]!.line,
    spoken: 'I will forgive you for what you did to my brother.',
  },
  {
    id: 'plain',
    kind: 'swapped',
    line: BASE[4]!.line,
    spoken: 'I will never forgive you for what you did to my sister.',
  },
  {
    id: 'numbers',
    kind: 'swapped',
    line: BASE[0]!.line,
    spoken: 'Twenty-six thousand dollars, by 9:30 tomorrow, or the deal is off.',
  },
  { id: 'names', kind: 'dropped', line: BASE[2]!.line, spoken: 'Niamh would have hated this.' },
];

await runCli(async () => {
  const { values } = parseArgs({
    options: {
      mock: { type: 'boolean', default: false },
      models: { type: 'string', default: Object.keys(STT_MODELS).join(',') },
      out: { type: 'string', default: 'evals/stt-acceptance.md' },
    },
  });
  const mode = values.mock ? 'mock' : 'real';
  const config = loadCliConfig();
  await preflight(config, mode);
  const rt = await openRuntime(config, mode);
  const runId = `stt-acceptance-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const deps = { jobs: rt.jobs, logger: silentLogger };
  const tts = rt.providers.tts(config.TTS_MODEL);
  const voice = {
    voiceId: config.TTS_VOICE_ID,
    speed: config.TTS_SPEED,
    emotion: config.TTS_EMOTION,
    englishNormalization: config.TTS_ENGLISH_NORMALIZATION,
  };
  const opts = { timeoutMs: config.TTS_TIMEOUT_MS, pollIntervalMs: config.POLL_INTERVAL_MS, reuse: false };

  // One TTS take per spoken text, shared by every STT model.
  const takes = new Map<string, { url: string; durationS: number }>();
  for (const [i, c] of CASES.entries()) {
    if (takes.has(c.spoken)) continue;
    const { result } = await generateOnceQueued(
      deps,
      { runId, stage: 'tts', shotIndex: null, attempt: i + 1, providerKind: 'tts', model: tts.model },
      tts,
      { text: c.spoken, voice },
      opts,
    );
    takes.set(c.spoken, {
      url: result.audioUrl,
      durationS: result.durationS ?? c.spoken.split(' ').length * 0.4,
    });
    process.stderr.write(`tts: ${c.id} (${c.kind})\n`);
  }

  const rows: string[] = [];
  let blockers = 0;
  let falseFailures = 0;
  for (const modelKey of values.models.split(',').map((s) => s.trim())) {
    const stt = rt.providers.stt(modelKey);
    for (const [i, c] of CASES.entries()) {
      const take = takes.get(c.spoken)!;
      const { result } = await generateOnceQueued(
        deps,
        { runId, stage: 'verify_audio', shotIndex: i, attempt: 1, providerKind: 'stt', model: stt.model },
        stt,
        { audioUrl: take.url, language: config.STT_LANGUAGE, audioDurationS: take.durationS },
        { ...opts, timeoutMs: config.STT_TIMEOUT_MS },
      );
      const diff = verbatimDiff(c.line, result.transcript);
      const expected = c.kind === 'correct';
      const ok = diff.match === expected;
      if (!ok && !expected) blockers++;
      if (!ok && expected) falseFailures++;
      const verdict = ok ? 'ok' : expected ? 'FALSE FAILURE' : 'FALSE PASS (blocker)';
      rows.push(
        `| ${modelKey} | ${c.id} | ${c.kind} | ${diff.match ? 'match' : 'mismatch'} | ${verdict} | ${result.transcript.replace(/\|/g, '\\|')} | ${renderDiff(diff).replace(/\|/g, '\\|')} |`,
      );
      process.stderr.write(`${modelKey} ${c.id} ${c.kind}: ${verdict}\n`);
    }
  }
  const cost = (await rt.jobs.listByRun(runId)).reduce((s, r) => s + (r.cost_usd ?? 0), 0);
  const md = [
    '# STT acceptance check',
    '',
    `${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${mode === 'mock' ? 'MOCK providers' : 'real providers'} · TTS \`${config.TTS_MODEL}\` · run ID \`${runId}\` · cost $${cost.toFixed(4)} (list-price estimate)`,
    '',
    'Altered takes (a word dropped or swapped) must be a mismatch against the original line: a match is a false pass and blocks that STT model (ADR 0010). Correct takes must match: a mismatch is a false failure for the normaliser.',
    '',
    `Result: ${blockers} false pass(es), ${falseFailures} false failure(s).`,
    '',
    '| STT model | Line | Take | Check | Verdict | Transcript | Diff against the line |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
  await mkdir(path.dirname(values.out), { recursive: true });
  await writeFile(values.out, md);
  process.stdout.write(
    `\n${blockers} false pass(es), ${falseFailures} false failure(s). Report: ${values.out}\n`,
  );
  return blockers > 0 ? EXIT.failed : EXIT.done;
});
