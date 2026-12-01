import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { newRunId } from '../src/workflow/paths.ts';
import { startRun } from '../src/workflow/runs.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, tempDir } from './helpers.ts';

const FORMAT = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_[0-9a-f]{8}$/;

describe('run ID', () => {
  it('sorts by start time', () => {
    const ids = ['2026-09-30T23:59:59.999Z', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.001Z'].map(
      (t) => newRunId(new Date(t)),
    );
    expect([...ids].reverse().sort()).toEqual(ids);
    for (const id of ids) expect(id).toMatch(FORMAT);
  });

  it('names the folder of a started run', async () => {
    const dir = await tempDir('hw-run-id-');
    const rt = await mockRuntime(dir);
    try {
      const { runId } = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
      expect(runId).toMatch(FORMAT);
      expect(await readdir(dir)).toContain(runId);
    } finally {
      await rt.close();
      await cleanup(dir);
    }
  });
});
