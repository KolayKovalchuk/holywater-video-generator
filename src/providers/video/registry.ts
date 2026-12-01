import type { FalModelSpec } from '../fal/transport.ts';
import type { VideoRequest, VideoResult } from '../types.ts';
import { geminiOmniFlash12 } from './gemini-omni-flash-1-2.ts';
import { seedance2 } from './seedance-2.ts';

/** Video models by config key (VIDEO_MODEL). */
export const VIDEO_MODELS: Record<string, FalModelSpec<VideoRequest, VideoResult>> = {
  [geminiOmniFlash12.key]: geminiOmniFlash12,
  [seedance2.key]: seedance2,
};
