import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type Client, createClient } from '@libsql/client';

/**
 * Our own tables live in the same libSQL file as the Mastra snapshots (ADR 0004):
 * - `generation_jobs`: one row per paid attempt, LLM calls included. The only store for
 *   job state, cost and latency.
 * - `verify_decisions`: every verdict on a voiceover take, by STT or by a human (ADR 0009).
 */

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS generation_jobs (
    id               TEXT PRIMARY KEY,
    run_id           TEXT NOT NULL,
    stage            TEXT NOT NULL,
    shot_index       INTEGER,
    attempt          INTEGER NOT NULL,
    provider_kind    TEXT NOT NULL,
    model            TEXT NOT NULL,
    idempotency_key  TEXT NOT NULL UNIQUE,
    content_key      TEXT NOT NULL,
    request_id       TEXT,
    status           TEXT NOT NULL,
    input_json       TEXT,
    output_json      TEXT,
    error            TEXT,
    cost_usd         REAL,
    latency_ms       INTEGER,
    reused_from      TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS generation_jobs_run ON generation_jobs(run_id)',
  'CREATE INDEX IF NOT EXISTS generation_jobs_content ON generation_jobs(content_key, status)',
  `CREATE TABLE IF NOT EXISTS verify_decisions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id        TEXT NOT NULL,
    take_attempt  INTEGER NOT NULL,
    decided_by    TEXT NOT NULL,
    decision      TEXT NOT NULL,
    diff_json     TEXT,
    note          TEXT,
    created_at    TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS verify_decisions_run ON verify_decisions(run_id)',
];

export type Db = Client;

export async function openDb(url: string): Promise<Db> {
  if (url.startsWith('file:')) {
    const file = url.slice('file:'.length);
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  const client = createClient({ url });
  if (url.startsWith('file:')) {
    // Mastra's store and this client write to the same file; wait on a lock instead of failing.
    await client.execute('PRAGMA busy_timeout = 10000');
  }
  for (const sql of MIGRATIONS) await client.execute(sql);
  return client;
}

export function nowIso(): string {
  return new Date().toISOString();
}
