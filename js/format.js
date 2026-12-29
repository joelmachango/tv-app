// Small text helpers. No DOM, so the tests can run them in Node.
export const TICKS = 10000000; // Emby counts time in 100 ns steps.

export const seconds = (ticks) => (ticks ? ticks / TICKS : 0);

export function clock(total) {
  const t = Math.max(0, Math.floor(total || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function duration(ticks) {
  const m = Math.round(seconds(ticks) / 60);
  if (!m) return '';
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** "S2 E8", or the air date where seasons are years (sports), as on Android TV. */
export function episodeLabel(item) {
  const season = item.ParentIndexNumber;
  if (season >= 1900 && season <= 2100 && item.PremiereDate) return airDate(item.PremiereDate);
  if (season == null || item.IndexNumber == null) return '';
  return `S${season} E${item.IndexNumber}`;
}

export function airDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function progress(item) {
  const at = item.UserData && item.UserData.PlaybackPositionTicks;
  return at && item.RunTimeTicks ? Math.min(1, at / item.RunTimeTicks) : 0;
}

export function metaLine(item) {
  const parts = [];
  if (item.Type === 'Episode') parts.push(episodeLabel(item), item.Name);
  else if (item.ProductionYear) parts.push(String(item.ProductionYear));
  parts.push(duration(item.RunTimeTicks));
  if (progress(item)) {
    const left = item.RunTimeTicks - item.UserData.PlaybackPositionTicks;
    parts.push(`${duration(left) || '1 min'} left`);
  } else if (item.Genres && item.Genres.length) parts.push(item.Genres.slice(0, 2).join(', '));
  return parts.filter(Boolean).join(' · ');
}
