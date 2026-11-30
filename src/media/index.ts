/**
 * The media module: the only place that calls FFmpeg or node-av (ADR 0012).
 * Stages, mocks and the smoke check import from here.
 */
export { audioLevelsDb, brightPixelShare, findSilences } from './analyse.ts';
export { type AssembleInput, assembleArgs, assembleFinal, type MixLevels } from './assemble.ts';
export { extractAudio } from './extract-audio.ts';
export { checkFfmpeg, ffmpegBinary, runFfmpeg, setFfmpegPath } from './ffmpeg.ts';
export { type MediaInfo, MediaInfoSchema, probeMedia, streamDurationS } from './probe.ts';
export { buildAss, type SubtitleCue } from './subtitles.ts';
export { makeBlankVideo, makeTestTone, makeTestVideo } from './test-media.ts';
