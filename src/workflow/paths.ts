import path from 'node:path';

/**
 * Run folder layout: runs/<runId>/ holds the media files and the saved reports.
 *   audio/take-<n>.mp3          every TTS take
 *   shots/shot-<k>-try-<n>.mp4  every video attempt, as downloaded
 *   work/shot-<k>-try-<n>.mp3   an accepted clip's own audio, as sent to STT
 *   work/subtitles.ass          intermediate files for assembly
 *   final.mp4                   the result
 *   report_<UTC time>.md        a report, as the database was at that time; no code reads it
 */
export const runPaths = {
  dir: (runsDir: string, runId: string) => path.join(runsDir, runId),
  take: (runDir: string, attempt: number) => path.join(runDir, 'audio', `take-${attempt}.mp3`),
  shot: (runDir: string, shotIndex: number, attempt: number) =>
    path.join(runDir, 'shots', `shot-${shotIndex + 1}-try-${attempt}.mp4`),
  clipAudio: (runDir: string, shotIndex: number, attempt: number) =>
    path.join(runDir, 'work', `shot-${shotIndex + 1}-try-${attempt}.mp3`),
  subtitles: (runDir: string) => path.join(runDir, 'work', 'subtitles.ass'),
  final: (runDir: string) => path.join(runDir, 'final.mp4'),
  report: (runDir: string, at: Date) =>
    path.join(runDir, `report_${at.toISOString().replace(/[:.]/g, '-')}.md`),
};
