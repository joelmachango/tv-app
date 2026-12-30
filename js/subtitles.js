// WebVTT to cues. The app draws them itself, so size and position stay the
// same on every VIDAA version.
const time = (text) => {
  const p = text.trim().split(':').map(Number);
  return p.reduce((total, part) => total * 60 + part, 0);
};

export const plainText = (text) => String(text).replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

export function parseVtt(text) {
  const cues = [];
  String(text).replace(/\r/g, '').split(/\n{2,}/).forEach((block) => {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) return;
    const [from, rest] = lines[at].split('-->');
    const start = time(from);
    const end = time(rest.trim().split(/\s/)[0]);
    const body = plainText(lines.slice(at + 1).join('\n'));
    if (body && end > start) cues.push({ start, end, text: body });
  });
  return cues;
}

/** The full text track in a language: plain before hearing-impaired, never forced-only. */
export function pickSubtitle(streams, language) {
  const short = { eng: 'en' };
  const text = (s) => (s.IsTextSubtitleStream != null ? s.IsTextSubtitleStream : /srt|subrip|ass|ssa|vtt/i.test(s.Codec || ''));
  const name = (s) => `${s.DisplayTitle || ''} ${s.Title || ''}`;
  const good = streams.filter((s) => text(s) && !s.IsForced && !/forced/i.test(name(s))
    && s.Language && (s.Language === language || s.Language === short[language]));
  return good.find((s) => !s.IsHearingImpaired && !/\b(sdh|cc)\b/i.test(name(s))) || good[0] || null;
}

export const cueAt = (cues, now) => cues.filter((c) => c.start <= now && now < c.end).map((c) => c.text).join('\n');
