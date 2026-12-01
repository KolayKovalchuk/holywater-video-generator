import type { FalModelSpec } from '../fal/transport.ts';
import type { SttRequest, SttResult } from '../types.ts';

/** Sends the uploaded `audioFile` in place of `audioUrl`, when the request has one. */
export const uploadAudio: NonNullable<FalModelSpec<SttRequest, SttResult>['upload']> = async (req, upload) =>
  req.audioFile ? { ...req, audioUrl: await upload(req.audioFile, req.audioUrl) } : req;
