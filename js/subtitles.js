// WebVTT to cues. The app draws them itself, so size and position stay the
// same on every VIDAA version.
const time = (text) => {
  const p = text.trim().split(':').map(Number);
  return p.reduce((total, part) => total * 60 + part, 0);
};

export function parseVtt(text) {
  const cues = [];
  String(text).replace(/\r/g, '').split(/\n{2,}/).forEach((block) => {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) return;
    const [from, rest] = lines[at].split('-->');
    const start = time(from);
    const end = time(rest.trim().split(/\s/)[0]);
    const body = lines.slice(at + 1).join('\n')
      .replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
    if (body && end > start) cues.push({ start, end, text: body });
  });
  return cues;
}

export const cueAt = (cues, now) => cues.filter((c) => c.start <= now && now < c.end).map((c) => c.text).join('\n');
