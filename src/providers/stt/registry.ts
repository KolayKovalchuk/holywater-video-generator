import type { FalModelSpec } from '../fal/transport.ts';
import type { SttRequest, SttResult } from '../types.ts';
import { elevenlabsScribeV2 } from './elevenlabs-scribe-v2.ts';
import { whisperLargeV3 } from './whisper-large-v3.ts';

/** STT models by config key (STT_MODEL). */
export const STT_MODELS: Record<string, FalModelSpec<SttRequest, SttResult>> = {
  [elevenlabsScribeV2.key]: elevenlabsScribeV2,
  [whisperLargeV3.key]: whisperLargeV3,
};
