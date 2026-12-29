import { el } from './ui.js';
import { Grid } from './focus.js';
import { clock, metaLine, seconds } from './format.js';
import { cueAt, parseVtt } from './subtitles.js';
import { chooseStream, CONVERT, detect, deviceProfile, isTextSubtitle, ORIGINAL, parseAgent, playbackRequest, REPACKAGE, startLevel } from './profile.js';

const REPORT_EVERY = 10000;
const START_LIMIT = 25000; // A file that shows no picture by then counts as failed.
const HOW = { [ORIGINAL]: 'Original file', [REPACKAGE]: 'Repackaged by the server', [CONVERT]: 'Converted by the server' };

export function deviceCaps() {
  const video = document.createElement('video');
  return detect(parseAgent(navigator.userAgent), (t) => video.canPlayType(t) !== '',
    (t) => !!(window.MediaSource && MediaSource.isTypeSupported(t)));
}

export class Player {
  constructor(app, item, { start = 0 } = {}) {
    this.app = app;
    this.emby = app.emby;
    this.item = item;
    this.position = start;
    this.level = ORIGINAL;
    this.caps = deviceCaps();
    this.cues = [];
    this.run = 0;

    this.video = el('video');
    this.video.setAttribute('playsinline', '');
    this.captions = el('div', 'captions');
    this.how = el('div', 'how dim');
    this.played = el('div', 'played');
    this.buffered = el('div', 'buffered');
    this.knob = el('div', 'knob');
    this.now = el('span');
    this.left = el('span');
    this.state = el('div', 'state', 'Loading…');
    const episode = item.Type === 'Episode';
    this.osd = el('div', 'osd', [
      el('div', 'heading', [el('b', 'clip', item.SeriesName || item.Name), el('span', 'dim', episode ? metaLine({ ...item, UserData: null, RunTimeTicks: 0, Genres: null }) : String(item.ProductionYear || ''))]),
      this.how,
      el('div', 'line', [this.buffered, this.played, this.knob]),
      el('div', 'times', [this.now, this.left]),
      el('div', 'hint dim', 'OK pause  ·  Left and right skip  ·  Down sound and subtitles  ·  Back leave'),
    ]);
    this.node = el('div', 'page player', [this.video, this.captions, this.osd, this.state]);

    const on = (name, act) => this.video.addEventListener(name, act);
    on('playing', () => { this.started = true; clearTimeout(this.startTimer); this.say(''); this.wake(); this.draw(); });
    on('waiting', () => this.say('Buffering…'));
    on('pause', () => { if (!this.leaving && !this.video.ended) { this.say('Paused'); this.progress('pause'); } });
    on('play', () => { if (this.started) { this.say(''); this.progress('unpause'); } });
    on('seeked', () => { if (this.started) { if (!this.video.paused) this.say(''); this.progress('timeupdate'); } });
    on('timeupdate', () => {
      if (!this.started || this.target != null) return;
      if (!this.video.seeking) this.position = this.video.currentTime;
      this.draw();
    });
    on('ended', () => { this.position = this.duration; this.leave(); });
    on('error', () => { if (this.play && !this.hls) this.failed(); });
    // Power off or the Home button: the last position still has to reach Emby.
    this.onHide = () => { if (document.visibilityState === 'hidden') this.stop({ keepalive: true }); };
    this.onShow = () => { if (document.visibilityState === 'visible' && !this.play && !this.leaving && this.started) this.load(); };
    document.addEventListener('visibilitychange', this.onHide);
    document.addEventListener('visibilitychange', this.onShow);
    this.onUnload = () => this.stop({ keepalive: true });
    window.addEventListener('pagehide', this.onUnload);
  }

  get duration() { return seconds((this.source && this.source.RunTimeTicks) || this.item.RunTimeTicks) || this.video.duration || 0; }

  shown() { this.load(); }
  say(text) { this.state.textContent = text; }

  async load() {
    const run = ++this.run;
    this.started = false;
    this.say('Loading…');
    try {
      if (!this.source) {
        // The full track list, for this one title only. A film's page already has it.
        const detail = this.item.MediaSources ? this.item : await this.emby.item(this.item.Id);
        if (run !== this.run) return;
        this.source = (detail.MediaSources || [])[0];
        if (!this.source) throw new Error('The server has no file for this title.');
        const tracks = (type) => (this.source.MediaStreams || []).filter((s) => s.Type === type);
        this.audio = tracks('Audio');
        this.subtitles = tracks('Subtitle');
        const first = this.audio.find((s) => s.Index === this.source.DefaultAudioStreamIndex) || this.audio.find((s) => s.IsDefault) || this.audio[0];
        this.defaultAudio = first && first.Index;
        this.audioIndex = this.defaultAudio;
      }
      const burn = this.subtitle && !isTextSubtitle(this.subtitle) ? this.subtitle.Index : null;
      const level = Math.max(this.level, startLevel({ defaultAudio: this.defaultAudio, audioIndex: this.audioIndex, burnSubtitle: burn }));
      const info = await this.emby.playbackInfo(this.item.Id, playbackRequest({
        userId: this.emby.userId, sourceId: this.source.Id, audioIndex: this.audioIndex, burnSubtitle: burn, level, caps: this.caps,
      }));
      if (run !== this.run) return;
      const source = (info.MediaSources || []).find((s) => s.Id === this.source.Id) || (info.MediaSources || [])[0];
      const stream = source && chooseStream(source, level, deviceProfile(this.caps, level).TranscodingProfiles[0].VideoCodec);
      if (!stream) throw new Error('This account may not play this title on the server.');
      this.play = { itemId: this.item.Id, sourceId: source.Id, playSessionId: info.PlaySessionId, method: stream.method };
      this.usedLevel = stream.level;
      this.how.textContent = HOW[stream.level];
      if (stream.kind === 'file') this.openFile(this.emby.fileUrl(this.item.Id, source, info.PlaySessionId));
      else this.openHls(this.emby.offeredUrl(stream.url));
      this.startTimer = setTimeout(() => this.failed(), START_LIMIT);
      this.emby.report('', this.play, this.position, { AudioStreamIndex: this.audioIndex, SubtitleStreamIndex: this.subtitle ? this.subtitle.Index : -1, IsPaused: false }).catch(() => {});
      this.reporter = setInterval(() => { if (!this.video.paused) this.progress('timeupdate'); }, REPORT_EVERY);
    } catch (error) {
      if (run === this.run) this.giveUp(error.message);
    }
  }

  begin() {
    const promise = this.video.play();
    if (promise) promise.catch((e) => { if (e.name === 'NotAllowedError') this.say('Press OK to play'); });
  }

  openFile(url) {
    const video = this.video;
    video.src = url;
    const from = this.position;
    if (from > 0) video.addEventListener('loadedmetadata', () => { video.currentTime = from; }, { once: true });
    this.begin();
  }

  openHls(url) {
    if (!window.Hls || !window.Hls.isSupported()) {
      // Older TVs without MSE may still open HLS themselves.
      if (this.video.canPlayType('application/vnd.apple.mpegurl')) this.openFile(url); else this.giveUp('This TV cannot play converted video.');
      return;
    }
    // A short buffer keeps the server from encoding far ahead of the viewer.
    const hls = new window.Hls({ startPosition: this.position, maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30 });
    this.hls = hls;
    hls.on(window.Hls.Events.ERROR, (event, data) => { if (data.fatal && this.hls === hls) this.failed(); });
    hls.loadSource(url);
    hls.attachMedia(this.video);
    this.begin();
  }

  /** The TV refused the stream: try the next, costlier delivery. */
  async failed() {
    if (this.leaving || !this.play) return;
    if (this.usedLevel >= CONVERT) { await this.stop(); this.giveUp('This TV could not play the video.'); return; }
    this.level = this.usedLevel + 1;
    await this.stop();
    if (!this.leaving) this.load();
  }

  giveUp(message) {
    this.stop();
    this.started = false;
    this.run++;
    this.say(`${message} Press Back.`);
  }

  progress(event) {
    if (!this.play || !this.started) return;
    this.emby.report('/Progress', this.play, this.position, {
      EventName: event, IsPaused: this.video.paused,
      AudioStreamIndex: this.audioIndex, SubtitleStreamIndex: this.subtitle ? this.subtitle.Index : -1,
    }).catch(() => {}); // The next report carries the newer position.
  }

  /** Closes the stream, saves the position and ends any encoder. Safe to call twice. */
  async stop(options = {}) {
    const play = this.play;
    if (!play) return;
    this.play = null;
    clearInterval(this.reporter);
    clearTimeout(this.startTimer);
    clearTimeout(this.seekTimer);
    if (this.target != null) { this.position = this.target; this.target = null; }
    if (this.hls) { const hls = this.hls; this.hls = null; hls.destroy(); }
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.app.changed = true;
    const jobs = [this.emby.report('/Stopped', play, this.position, {}, options)
      .catch(() => (options.keepalive ? null : this.emby.report('/Stopped', play, this.position)))];
    if (play.method !== 'DirectPlay') jobs.push(this.emby.stopEncoding(play.playSessionId, options));
    await Promise.all(jobs.map((j) => j.catch(() => {})));
  }

  async leave() {
    if (this.leaving) return;
    this.leaving = true;
    this.run++;
    this.say('');
    // The page below reads the saved position, so it waits for the save, but not for long.
    await Promise.race([this.stop(), new Promise((r) => setTimeout(r, 3000))]);
    this.app.changed = true;
    if (this.app.page === this) this.app.close();
  }

  closed() {
    this.leaving = true;
    this.stop();
    clearTimeout(this.hideTimer);
    document.removeEventListener('visibilitychange', this.onHide);
    document.removeEventListener('visibilitychange', this.onShow);
    window.removeEventListener('pagehide', this.onUnload);
  }

  // --- Controls ---
  wake() {
    this.node.classList.add('shown');
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { if (!this.video.paused && this.target == null) this.node.classList.remove('shown'); }, 4000);
    this.draw();
  }

  draw() {
    const total = this.duration;
    const at = this.target != null ? this.target : this.position;
    const percent = (value) => `${total ? Math.min(100, (value / total) * 100) : 0}%`;
    this.played.style.width = percent(at);
    this.knob.style.left = percent(at);
    const ranges = this.video.buffered;
    let end = 0;
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= at + 1) end = Math.max(end, ranges.end(i));
    this.buffered.style.width = percent(end);
    this.now.textContent = clock(at);
    this.left.textContent = `-${clock(total - at)}`;
    const text = cueAt(this.cues, this.video.currentTime);
    if (this.captions.textContent !== text) this.captions.textContent = text;
  }

  /** Presses add up and jump once, so holding the key is one request. */
  skip(by, repeat) {
    if (!this.started) return;
    const from = this.target != null ? this.target : this.position;
    this.target = Math.max(0, Math.min(this.duration - 5, from + by * (repeat ? 3 : 1)));
    this.wake();
    clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => {
      this.position = this.target;
      this.target = null;
      this.video.currentTime = this.position;
      this.wake();
    }, 500);
  }

  toggle(want) {
    const play = want == null ? this.video.paused : want;
    if (play) this.begin(); else this.video.pause();
    this.wake();
  }

  onKey(name, event) {
    if (this.panel) {
      if (name === 'back' || name === 'left') { this.closePanel(); return true; }
      return !['up', 'down', 'ok'].includes(name);
    }
    const repeat = !!(event && event.repeat);
    switch (name) {
      case 'ok': case 'playpause': if (!repeat && this.play) this.toggle(); break;
      case 'play': this.toggle(true); break;
      case 'pause': this.toggle(false); break;
      case 'left': case 'rewind': this.skip(-10, repeat); break;
      case 'right': case 'forward': this.skip(30, repeat); break;
      case 'up': this.wake(); break;
      case 'down': if (this.source) this.openPanel(); break;
      case 'stop': case 'back': this.leave(); break;
      default:
    }
    return true;
  }

  // --- Sound and subtitles ---
  openPanel() {
    const option = (label, selected, act) => ({
      node: el('div', `option clip${selected ? ' selected' : ''}`, label), onOk: () => { this.closePanel(); if (!selected) act(); },
    });
    const name = (s) => s.DisplayTitle || s.Language || s.Codec;
    const audio = this.audio.map((s) => option(name(s), s.Index === this.audioIndex, () => { this.audioIndex = s.Index; this.restart(); }));
    const subtitles = [option('Off', !this.subtitle, () => this.setSubtitle(null))].concat(this.subtitles.map((s) =>
      option(name(s) + (isTextSubtitle(s) ? '' : ' (server must convert)'), this.subtitle === s, () => this.setSubtitle(s))));
    const all = audio.concat(subtitles);
    const inner = el('div', '', [el('h3', '', 'Sound'), ...audio.map((o) => o.node), el('h3', '', 'Subtitles'), ...subtitles.map((o) => o.node)]);
    this.panel = el('div', 'tracks', inner);
    this.node.append(this.panel);
    this.grid = new Grid(all.map((o) => ({ items: [o] })));
    this.layout = () => {
      const focused = this.grid.current.node;
      inner.style.transform = `translateY(${-Math.max(0, focused.offsetTop - 800)}px)`;
    };
    this.app.focus();
  }

  closePanel() {
    this.panel.remove();
    this.panel = null;
    this.grid = null;
    this.layout = null;
    this.app.focus();
  }

  async setSubtitle(stream) {
    const burned = (s) => !!s && !isTextSubtitle(s);
    const reload = burned(this.subtitle) || burned(stream);
    this.subtitle = stream;
    this.cues = [];
    this.draw();
    if (reload) this.restart();
    if (!stream || burned(stream)) return;
    try {
      const cues = parseVtt(await this.emby.subtitle(this.item.Id, this.source.Id, stream.Index));
      if (this.subtitle === stream) this.cues = cues;
    } catch (error) {
      if (this.subtitle === stream) { this.subtitle = null; this.say('Subtitles could not be loaded.'); setTimeout(() => this.say(this.video.paused ? 'Paused' : ''), 3000); }
    }
  }

  async restart() {
    this.run++;
    this.say('Loading…');
    await this.stop();
    if (!this.leaving) this.load();
  }
}
