// Emby API client. The calls and their limits follow docs/emby-bridge.md:
// the server is shared, and one heavy query stalls it for everybody.
import { TICKS } from './format.js';

const CLIENT = 'Silo VIDAA';
const VERSION = '0.1';
const ROW_LIMIT = 20;
const MAX_IN_FLIGHT = 4;
// The server reads the whole film to find its subtitles. A gateway may cut that off after 30 seconds.
const SUBTITLE_LIMIT = 40 * 1000;
// Never add MediaStreams here: on lists it made our server stall for 30 seconds.
export const CARD_FIELDS =
  'Overview,Genres,ProductionYear,OfficialRating,CommunityRating,RunTimeTicks,PremiereDate';
const DETAIL_FIELDS = `${CARD_FIELDS},MediaSources,People,Taglines`;
const ROW_IMAGES = { EnableImageTypes: 'Primary,Backdrop,Logo,Thumb', ImageTypeLimit: '1' };

export class EmbyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** "tv.example.com" -> "https://tv.example.com". Local addresses may stay on http. */
export function normalizeServer(text) {
  let value = String(text || '').trim().replace(/\/+$/, '');
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) {
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(value);
    value = (local ? 'http://' : 'https://') + value;
  }
  return value.replace(/\/(web|emby)(\/.*)?$/i, '');
}

export class Emby {
  constructor({ server, deviceId, token = null, userId = null, fetch: fetcher }) {
    this.server = server;
    this.deviceId = deviceId;
    this.token = token;
    this.userId = userId;
    this.fetch = fetcher || ((...args) => window.fetch(...args));
    this.running = 0;
    this.waiting = [];
    this.onSignedOut = null;
  }

  /**
   * Who is calling, as query parameters. A header would make the browser send a
   * permission request (CORS preflight) before every read, doubling the load.
   */
  url(path, query = {}) {
    const all = {
      ...query,
      'X-Emby-Client': CLIENT,
      'X-Emby-Client-Version': VERSION,
      'X-Emby-Device-Name': 'VIDAA TV',
      'X-Emby-Device-Id': this.deviceId,
      'X-Emby-Token': this.token,
    };
    const text = Object.keys(all).filter((k) => all[k] != null)
      .map((k) => `${k}=${encodeURIComponent(all[k])}`).join('&');
    return `${this.server}${path}${path.includes('?') ? '&' : '?'}${text}`;
  }

  async send(method, path, query, body, options = {}) {
    if (!options.keepalive) await this.slot();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), options.timeout || 30000);
    try {
      const reply = await this.fetch(this.url(path, query), {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        keepalive: !!options.keepalive,
        signal: abort.signal,
      });
      if (reply.status === 401 && this.token && this.onSignedOut) this.onSignedOut();
      if (!reply.ok) throw new EmbyError(reply.status, `The server answered ${reply.status}.`);
      const text = await reply.text();
      return options.text ? text : (text ? JSON.parse(text) : null);
    } catch (error) {
      if (error instanceof EmbyError) throw error;
      throw new EmbyError(0, error.name === 'AbortError' ? 'The server took too long to answer.' : 'The server could not be reached.');
    } finally {
      clearTimeout(timer);
      if (!options.keepalive) this.release();
    }
  }

  slot() {
    if (this.running < MAX_IN_FLIGHT) { this.running++; return Promise.resolve(); }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  release() {
    const next = this.waiting.shift();
    if (next) next(); else this.running--;
  }

  get(path, query) { return this.send('GET', path, query); }

  // --- Sign-in ---
  publicInfo() { return this.get('/System/Info/Public'); }

  async signIn(name, password) {
    const reply = await this.send('POST', '/Users/AuthenticateByName', {}, { Username: name, Pw: password });
    this.token = reply.AccessToken;
    this.userId = reply.User.Id;
    return reply;
  }

  signOut() { return this.send('POST', '/Sessions/Logout'); }

  // --- Home ---
  async resume() {
    return (await this.get(`/Users/${this.userId}/Items/Resume`, {
      Limit: ROW_LIMIT, MediaTypes: 'Video', Fields: CARD_FIELDS, EnableTotalRecordCount: false, ...ROW_IMAGES,
    })).Items;
  }

  async nextUp(seriesId) {
    return (await this.get('/Shows/NextUp', {
      UserId: this.userId, SeriesId: seriesId, Limit: seriesId ? 1 : ROW_LIMIT, Fields: CARD_FIELDS,
      // Without a cutoff Emby scans everything the user ever watched. Rounded to the day.
      NextUpDateCutoff: seriesId ? undefined : `${new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)}T00:00:00Z`,
      ...ROW_IMAGES,
    })).Items;
  }

  /** Movie and show libraries; the rest have no player here yet. */
  async libraries() {
    const views = (await this.get(`/Users/${this.userId}/Views`)).Items;
    return views.filter((v) => ['movies', 'tvshows'].includes(String(v.CollectionType).toLowerCase()));
  }

  latest(libraryId) {
    return this.get(`/Users/${this.userId}/Items/Latest`, {
      ParentId: libraryId, Limit: ROW_LIMIT, Fields: CARD_FIELDS, GroupItems: true, ...ROW_IMAGES,
    });
  }

  // --- Library and search ---
  async browse(library, { sortBy, order, start, limit }) {
    return (await this.get(`/Users/${this.userId}/Items`, {
      ParentId: library.Id, Recursive: true, IncludeItemTypes: String(library.CollectionType).toLowerCase() === 'movies' ? 'Movie' : 'Series',
      SortBy: sortBy === 'SortName' ? sortBy : `${sortBy},SortName`, SortOrder: order, StartIndex: start, Limit: limit,
      Fields: CARD_FIELDS, EnableTotalRecordCount: false, ...ROW_IMAGES,
    })).Items;
  }

  async search(text) {
    return (await this.get(`/Users/${this.userId}/Items`, {
      SearchTerm: text, Recursive: true, IncludeItemTypes: 'Movie,Series', Limit: 24,
      Fields: CARD_FIELDS, EnableTotalRecordCount: false, ...ROW_IMAGES,
    })).Items;
  }

  // --- Title page ---
  item(id) { return this.get(`/Users/${this.userId}/Items/${id}`, { Fields: DETAIL_FIELDS }); }

  async seasons(seriesId) {
    return (await this.get(`/Shows/${seriesId}/Seasons`, { UserId: this.userId, EnableImages: false })).Items;
  }

  async episodes(seriesId, seasonId) {
    return (await this.get(`/Shows/${seriesId}/Episodes`, {
      UserId: this.userId, SeasonId: seasonId, Fields: CARD_FIELDS, ...ROW_IMAGES,
    })).Items;
  }

  /** The episode after this one, in this season or the next. Null at the end. */
  async nextEpisode(item) {
    if (item.Type !== 'Episode' || !item.SeriesId || !item.SeasonId) return null;
    const real = (e) => e.LocationType !== 'Virtual';
    const episodes = await this.episodes(item.SeriesId, item.SeasonId);
    const at = episodes.findIndex((e) => e.Id === item.Id);
    if (at < 0) return null;
    const next = episodes.slice(at + 1).find(real);
    if (next || !item.ParentIndexNumber) return next || null; // Specials lead nowhere.
    const season = (await this.seasons(item.SeriesId)).filter((s) => s.IndexNumber > item.ParentIndexNumber)
      .sort((a, b) => a.IndexNumber - b.IndexNumber)[0];
    return (season && (await this.episodes(item.SeriesId, season.Id)).find(real)) || null;
  }

  setPlayed(id, played) {
    return this.send(played ? 'POST' : 'DELETE', `/Users/${this.userId}/PlayedItems/${id}`);
  }

  // --- Playback ---
  playbackInfo(id, body) { return this.send('POST', `/Items/${id}/PlaybackInfo`, { UserId: this.userId }, body); }

  fileUrl(id, source, playSessionId) {
    const ext = String(source.Container || '').split(',')[0].replace(/[^a-z0-9]/gi, '');
    return `${this.server}/Videos/${id}/stream${ext ? `.${ext}` : ''}?Static=true&MediaSourceId=${encodeURIComponent(source.Id)}`
      + `&PlaySessionId=${encodeURIComponent(playSessionId)}&DeviceId=${encodeURIComponent(this.deviceId)}&api_key=${encodeURIComponent(this.token)}`;
  }

  /** Emby's own stream address, refused if it points at another server. */
  offeredUrl(offered) {
    const base = `${this.server}/`;
    const url = new URL(/^https?:/i.test(offered) ? offered : offered.replace(/^\/+/, ''), base);
    if (url.origin !== new URL(base).origin) throw new EmbyError(0, 'The server offered a stream on another address.');
    if (!url.searchParams.get('api_key')) url.searchParams.set('api_key', this.token);
    return url.toString();
  }

  subtitle(id, sourceId, index) {
    return this.send('GET', `/Videos/${id}/${sourceId}/Subtitles/${index}/0/Stream.vtt`, {}, undefined, { text: true, timeout: SUBTITLE_LIMIT });
  }

  /** kind: '' (start), '/Progress' or '/Stopped'. */
  report(kind, play, position, extra = {}, options = {}) {
    return this.send('POST', `/Sessions/Playing${kind}`, {}, {
      ItemId: play.itemId, MediaSourceId: play.sourceId, PlaySessionId: play.playSessionId,
      PlayMethod: play.method, PositionTicks: Math.floor(Math.max(0, position) * TICKS), CanSeek: true, ...extra,
    }, options);
  }

  /** Ends the server's encoder. Left running, it keeps loading a shared server. */
  stopEncoding(playSessionId, options) {
    return this.send('DELETE', '/Videos/ActiveEncodings', { DeviceId: this.deviceId, PlaySessionId: playSessionId }, undefined, options);
  }

  // --- Pictures ---
  image(id, type, tag, width) {
    return tag ? `${this.server}/Items/${id}/Images/${type}?tag=${encodeURIComponent(tag)}&maxWidth=${width}&quality=85` : null;
  }

  backdrop(item) {
    const own = item.BackdropImageTags && item.BackdropImageTags[0];
    if (own) return this.image(item.Id, 'Backdrop', own, 1280);
    const parent = item.ParentBackdropImageTags && item.ParentBackdropImageTags[0];
    return this.image(item.ParentBackdropItemId, 'Backdrop', parent, 1280);
  }

  logo(item) {
    const own = item.ImageTags && item.ImageTags.Logo;
    return own ? this.image(item.Id, 'Logo', own, 600) : this.image(item.ParentLogoItemId, 'Logo', item.ParentLogoImageTag, 600);
  }

  /** Wide card: an episode's own still, otherwise the title's wide artwork. */
  still(item) {
    const tags = item.ImageTags || {};
    const own = item.BackdropImageTags && item.BackdropImageTags[0];
    return (item.Type === 'Episode' && this.image(item.Id, 'Primary', tags.Primary, 480))
      || this.image(item.Id, 'Thumb', tags.Thumb, 480)
      || this.image(item.Id, 'Backdrop', own, 480)
      || this.image(item.ParentThumbItemId, 'Thumb', item.ParentThumbImageTag, 480)
      || this.image(item.ParentBackdropItemId, 'Backdrop', (item.ParentBackdropImageTags || [])[0], 480);
  }

  poster(item) {
    if (item.Type === 'Episode') return this.image(item.SeriesId, 'Primary', item.SeriesPrimaryImageTag, 320);
    return this.image(item.Id, 'Primary', (item.ImageTags || {}).Primary, 320);
  }
}
