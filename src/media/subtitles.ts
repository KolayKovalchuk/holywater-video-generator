/**
 * ASS subtitle file for the burn-in. Cue text comes from the input line, timing from the
 * verified take's STT word timings (ADR 0013); this module only writes the file.
 */

export type SubtitleCue = { startS: number; endS: number; text: string };

function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6_000);
  const s = Math.floor((cs % 6_000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function assText(text: string): string {
  // `{` `}` start override tags and `\` starts an escape in ASS; keep the words, drop the markup.
  return text.replace(/\\/g, '/').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, ' ');
}

export function buildAss(cues: SubtitleCue[], video: { width: number; height: number }): string {
  const fontSize = Math.round(video.height * 0.044);
  const outline = Math.max(2, Math.round(video.height * 0.0031));
  const marginV = Math.round(video.height * 0.19);
  const marginH = Math.round(video.width * 0.08);
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${video.width}`,
    `PlayResY: ${video.height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Arial,${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${outline},1,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = cues
    .filter((c) => c.endS > c.startS && c.text.trim().length > 0)
    .map((c) => `Dialogue: 0,${assTime(c.startS)},${assTime(c.endS)},Default,,0,0,0,,${assText(c.text)}`);
  return `${[...header, ...events].join('\n')}\n`;
}
