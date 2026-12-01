import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { EXIT, loadCliConfig, runCli } from './common.ts';

/**
 * `pnpm studio`: Mastra Studio on the traces in this checkout's database (ADR 0017). It opens
 * src/studio/index.ts, which has no workflows, so nothing can be run from it.
 */
await runCli(async () => {
  const config = loadCliConfig();
  const child = spawn('mastra', ['dev', '--dir', 'src/studio'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      // Studio runs from its own build folder, so it needs the absolute path.
      DB_URL: config.dbUrl,
      // No usage data and no price downloads: Studio is only a local viewer here.
      MASTRA_TELEMETRY_DISABLED: '1',
      MASTRA_OFFLINE: 'true',
    },
  });
  process.on('SIGINT', () => undefined); // Ctrl-C goes to Studio, which stops; then this command ends.
  const [code] = (await once(child, 'exit')) as [number | null];
  return code ? EXIT.failed : EXIT.done;
});
