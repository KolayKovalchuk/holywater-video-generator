# 0006 — Gemini Omni Flash 1.2 for dev and final videos, Seedance 2.0 as fallback
Status: Partly superseded by [0016](0016-clip-sound-under-the-voiceover.md)
Date: 2026-11-29
## Context
Each video is 1–2 shots, 8–30 s in total, 9:16. Models are called through fal and picked in config ([ADR 0005](0005-video-provider-fal.md)), so the model can change without code changes. The audio is a separate TTS voiceover (D3, see [ADR 0002](0002-voiceover-no-lip-sync.md)), so the model's own audio is not needed. The development budget is $20–30.
## Decision
Gemini Omni Flash 1.2 (`google/gemini-omni-flash/v1.2/text-to-video`) for both dev and final runs:
- Dev and evals at 360p: $0.027/s.
- Final 2 videos at 1080p: $0.12/s, about $7.40 for both.
- The model always generates audio, so the `assemble` stage drops it.

Why Gemini Omni Flash 1.2:
- It is #1 on LMArena, the biggest board (50 models, ~890k votes), and #6 on Artificial Analysis (Nov 2026).
- It was released only on Nov 5, 2026, but #2 and #3 on LMArena are its previous versions (1.1 and the first Omni Flash), so the model line is proven.
- It is one of the cheapest top models.
- Dev and final runs use the same model, so dev runs show what the final videos will look like.

Fallback: Seedance 2.0 at 720p (`bytedance/seedance-2.0/text-to-video`), $0.30/s. It is in the top 15 on all three boards: #5 on LMArena, #14 on Artificial Analysis, and its Fast tier is #3 on llm-stats. It comes from a different vendor (ByteDance), so a Google outage does not take out both models.

All prices are estimates: they are fal's list prices (Nov 2026), and the totals are worked out from them. The real cost is what fal charges, recorded in `generation_jobs`.
## Alternatives
- Wan 3.0: #1 on Artificial Analysis and clips up to 30 s, but #7 on LMArena and $0.20/s at 1080p.
- Kling 3.0 Pro: #1 on llm-stats, but #27 on Artificial Analysis and not on LMArena.
- Veo 3.1: Google's other video model, but #14 on LMArena and clips max out at 8 s.
## Consequences
- Easier: dev runs predict final quality.
- Harder: clips max out at 15 s, so a video over 15 s needs 2 shots.
- Harder: the fallback costs more than twice as much per second.
- Risk: version 1.2 is new, so its API and prices may still change. Mitigation: switch to Seedance in config.
- Risk: fal's docs list 9:16, but it is untested. Mitigation: `qc_video` checks 9:16 on every shot, so the first paid run shows it. If it fails, switch to Seedance in config.
- Full Version: automatic fallback to Seedance after repeated failures.
