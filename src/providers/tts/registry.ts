import type { FalModelSpec } from '../fal/transport.ts';
import type { TtsRequest, TtsResult } from '../types.ts';
import { elevenMultilingualV2 } from './eleven-multilingual-v2.ts';
import { minimaxSpeech02Hd } from './minimax-speech-02-hd.ts';

/** TTS models by config key (TTS_MODEL). */
export const TTS_MODELS: Record<string, FalModelSpec<TtsRequest, TtsResult>> = {
  [minimaxSpeech02Hd.key]: minimaxSpeech02Hd,
  [elevenMultilingualV2.key]: elevenMultilingualV2,
};
