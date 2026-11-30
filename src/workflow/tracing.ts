import { SpanType } from '@mastra/core/observability';
import { MastraStorageExporter, Observability } from '@mastra/observability';

/**
 * Tracing (ADR 0017): spans of every step and paid call, in the same libSQL file as the snapshots.
 * Traces are for people to look at. Nothing in the pipeline reads them.
 */
export function createObservability(): Observability {
  return new Observability({
    configs: {
      default: {
        serviceName: 'video-pipeline',
        exporters: [new MastraStorageExporter()],
        // They repeat what their parents hold.
        excludeSpanTypes: [SpanType.MODEL_CHUNK, SpanType.PROCESSOR_RUN, SpanType.WORKFLOW_CONDITIONAL_EVAL],
        // Mastra's logs stay on the console. The pipeline has its own logger.
        logging: { enabled: false },
      },
    },
  });
}

/** Names a run's traces after the run: a run has one trace per start, restart or retry. */
export function traceOptions(runId: string, mode: 'real' | 'mock'): { rootSpanName: string } {
  return { rootSpanName: `run ${runId}${mode === 'mock' ? ' (mock)' : ''}` };
}
