/**
 * Typed errors. The CLI maps them to exit codes:
 * ConfigError and InputError → 2, everything else → 1.
 */

/** A missing key, a bad config value, or an FFmpeg start check that failed. Exit code 2. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** The idea or a CLI argument is not usable. Exit code 2. */
export class InputError extends Error {
  override name = 'InputError';
}

/** A stage failed for good: its tries ran out, or a check failed that no retry can fix. */
export class StageError extends Error {
  override name = 'StageError';
  readonly stage: string;
  readonly report: unknown;

  constructor(stage: string, message: string, report?: unknown) {
    super(`[${stage}] ${message}`);
    this.stage = stage;
    this.report = report;
  }
}

/** A paid job that the provider reported as failed or expired. A new attempt may pass. */
export class GenerationFailedError extends Error {
  override name = 'GenerationFailedError';
  readonly expired: boolean;

  constructor(message: string, expired = false) {
    super(message);
    this.expired = expired;
  }
}

/** A paid job that did not finish within its timeout. The job may still finish on the provider. */
export class GenerationTimeoutError extends Error {
  override name = 'GenerationTimeoutError';
}

/** A transient error (network, 429, 5xx) that generateOnce retries with backoff. */
export class TransientError extends Error {
  override name = 'TransientError';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
