import { button, el } from './ui.js';
import { Grid } from './focus.js';
import { clock, metaLine, seconds } from './format.js';
import { cueAt, parseVtt, pickSubtitle, plainText } from './subtitles.js';
import { chooseStream, CONVERT, detect, deviceProfile, isTextSubtitle, ORIGINAL, parseAgent, playbackRequest, REPACKAGE, startLevel } from './profile.js';

const REPORT_EVERY = 10000;
const START_LIMIT = 25000; // A file that shows no picture by then counts as failed.
const NEXT_AT = 25; // Seconds before the end when the next episode is offered.
const REFUSED_TRIES = 8; // One stream per account: the last one can count for a minute after it closed.
const SIZES = ['Small', 'Medium', 'Large'];
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
// Measured on a Hisense A7: its browser holds about 40 seconds of 7 Mbps video, then refuses more.
// A quarter is left free: a jump needs room before the old part is cleared.
const ROOM = 26e6 * 8;
function bufferFor(bitrate) {
  const total = ROOM / (bitrate || 8e6);
  const ahead = Math.round(Math.max(8, Math.min(20, total * 0.75)));
  return { maxBufferLength: ahead, maxMaxBufferLength: ahead, frontBufferFlushThreshold: ahead, backBufferLength: Math.round(Math.max(2, Math.min(6, total * 0.2))) };
}
const FROZEN_AFTER = 20; // Seconds without movement before the stream is opened again.
const MAX_REVIVALS = 3;
// A shared server can take a while over the first piece after a jump.
const RETRY = { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 };
const PATIENT = { default: { maxTimeToFirstByteMs: 28000, maxLoadTimeMs: 120000, timeoutRetry: RETRY, errorRetry: RETRY } };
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
    this.wantsBack = true;
    this.refused = 0;
    this.revivals = 0;
    this.smooth = 0;
    this.prefs = { on: true, language: 'eng', size: 'Medium', ...app.saved.subtitles };

    // Outside the scaled stage and under it: some TVs draw video on a layer
    // of its own that ignores CSS transforms, which showed it zoomed in.
    this.video = el('video', 'film');
    document.body.insertBefore(this.video, document.body.firstChild);
    this.video.setAttribute('playsinline', '');
    this.captions = el('div', `captions ${this.prefs.size}`);
    this.note = el('div', 'note');
    this.buttons = el('div', 'controls');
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
      this.line = el('div', 'line', [this.buffered, this.played, this.knob]),
      el('div', 'times', [this.now, this.left]),
      this.buttons,
    ]);
    this.node = el('div', 'page player', [this.captions, this.osd, this.state, this.note]);
    this.controls = this.makeControls();

    const on = (name, act) => this.video.addEventListener(name, act);
    on('playing', () => { this.started = true; clearTimeout(this.startTimer); this.say(''); this.wake(); this.draw(); this.begun(); });
    on('waiting', () => this.say('Buffering…'));
    on('pause', () => { this.playLabel(); if (!this.leaving && !this.video.ended) { this.say('Paused'); this.progress('pause'); } });
    on('play', () => { this.playLabel(); if (this.started) { this.say(''); this.progress('unpause'); } });
    on('seeked', () => { if (this.started) { if (!this.video.paused) this.say(''); this.progress('timeupdate'); } });
    on('timeupdate', () => {
      // Closing a stream resets the clock to 0; that is not where the viewer was.
      if (!this.started || !this.play || this.target != null) return;
      if (!this.video.seeking) this.position = this.video.currentTime;
      this.draw();
      this.offerNext();
    });
    on('ended', () => { this.position = this.duration; if (this.next && !this.declined) this.playNext(); else this.leave(); });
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
        if (this.prefs.on) this.subtitle = pickSubtitle(this.subtitles, this.prefs.language);
        // Known from last time: do not wait half a minute for the server to fail again.
        if (this.subtitle && isTextSubtitle(this.subtitle) && this.slowText.includes(this.item.Id)) this.inStream = this.subtitle;
      }
      const burn = this.subtitle && !isTextSubtitle(this.subtitle) ? this.subtitle.Index : null;
      const inStream = burn == null ? this.inStream : null;
      this.streamCues = [];
      if (inStream && this.subtitle === inStream) this.cues = this.streamCues;
      const level = Math.max(this.level, inStream ? REPACKAGE : ORIGINAL, startLevel({ defaultAudio: this.defaultAudio, audioIndex: this.audioIndex, burnSubtitle: burn }));
      const info = await this.emby.playbackInfo(this.item.Id, playbackRequest({
        userId: this.emby.userId, sourceId: this.source.Id, audioIndex: this.audioIndex, burnSubtitle: burn, streamSubtitle: inStream ? inStream.Index : null, level, caps: this.caps,
      }));
      if (run !== this.run) return;
      const source = (info.MediaSources || []).find((s) => s.Id === this.source.Id) || (info.MediaSources || [])[0];
      const stream = source && chooseStream(source, level, deviceProfile(this.caps, level).TranscodingProfiles[0].VideoCodec);
      if (!stream && info.ErrorCode !== 'NoCompatibleStream' && this.refused < REFUSED_TRIES) {
        this.refused++;
        this.say('Waiting for the server to free your stream…');
        this.waitTimer = setTimeout(() => { if (run === this.run && !this.leaving) this.load(); }, 8000);
        return;
      }
      if (!stream) throw new Error('The server would not play this. Your account may be in use on another screen.');
      this.play = { itemId: this.item.Id, sourceId: source.Id, playSessionId: info.PlaySessionId, method: stream.method };
      this.usedLevel = stream.level;
      this.how.textContent = HOW[stream.level];
      if (stream.kind === 'file') this.openFile(this.emby.fileUrl(this.item.Id, source, info.PlaySessionId));
      else this.openHls(this.emby.offeredUrl(stream.url));
      this.startTimer = setTimeout(() => this.failed(), START_LIMIT);
      this.emby.report('', this.play, this.position, { AudioStreamIndex: this.audioIndex, SubtitleStreamIndex: this.subtitle ? this.subtitle.Index : -1, IsPaused: false }).catch(() => {});
      // Also while paused, or the server ends the stream after a minute.
      this.reporter = setInterval(() => this.progress('timeupdate'), REPORT_EVERY);
      this.still = 0;
      this.watcher = setInterval(() => this.watch(), 2000);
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
    const hls = new window.Hls({ startPosition: this.position, ...bufferFor(this.source.Bitrate), renderTextTracksNatively: false, fragLoadPolicy: PATIENT });
    this.hls = hls;
    if (this.inStream) this.readStreamText(hls);
    hls.on(window.Hls.Events.ERROR, (event, data) => { if (data.fatal && this.hls === hls) this.failed(); });
    hls.loadSource(url);
    hls.attachMedia(this.video);
    this.begin();
  }

  /**
   * Collects the subtitle pieces hls.js loads around the viewer's position. The
   * track is switched on in begun(): any sooner and hls.js asks for the start of
   * the film, which pulls the server's encoder away from where the video is.
   */
  readStreamText(hls) {
    const cues = this.streamCues;
    const seen = {};
    const { Events } = window.Hls;
    hls.on(Events.CUES_PARSED, (event, data) => data.cues.forEach((c) => {
      const text = plainText(c.text);
      const key = `${c.startTime.toFixed(2)} ${text}`;
      if (!text || seen[key]) return;
      seen[key] = true;
      cues.push({ start: c.startTime, end: c.endTime, text });
    }));
  }

  /** The TV refused the stream: try the next, costlier delivery. */
  async failed() {
    if (this.leaving || !this.play) return;
    if (this.inStream && !this.streamTextWorked) {
      // The film matters more than its subtitles: back to how it played before.
      this.inStream = null;
      this.noStreamText = true;
      this.app.save({ slowText: this.slowText.filter((id) => id !== this.item.Id) });
      this.dropSubtitle();
      await this.stop();
      if (!this.leaving) this.load();
      return;
    }
    if (this.usedLevel >= CONVERT) { await this.stop(); this.giveUp('This TV could not play the video.'); return; }
    this.level = this.usedLevel + 1;
    await this.stop();
    if (!this.leaving) this.load();
  }

  /** Opens the stream again, at the same place, when the picture has frozen. */
  watch() {
    const at = this.video.currentTime;
    const waiting = this.started && this.play && !this.video.paused && this.target == null;
    const moved = Math.abs(at - (this.lastAt || 0)) > 0.3;
    this.lastAt = at;
    if (!waiting || moved) {
      this.still = 0;
      if (waiting && ++this.smooth > 30) this.revivals = 0;
      return;
    }
    this.still += 2;
    this.smooth = 0;
    if (this.still < FROZEN_AFTER || this.revivals >= MAX_REVIVALS) return;
    this.revivals++;
    this.restart('Reconnecting…');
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
    clearInterval(this.watcher);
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
    this.video.remove();
    clearTimeout(this.hideTimer);
    clearTimeout(this.waitTimer);
    clearTimeout(this.nextTimer);
    document.removeEventListener('visibilitychange', this.onHide);
    document.removeEventListener('visibilitychange', this.onShow);
    window.removeEventListener('pagehide', this.onUnload);
  }

  // --- Controls ---
  wake() {
    this.node.classList.add('shown');
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { if (!this.video.paused && this.target == null) this.hide(); }, this.controlling ? 8000 : 4000);
    this.draw();
  }

  hide() {
    this.node.classList.remove('shown');
    if (this.controlling) this.leaveControls();
  }

  // --- Pointer ---
  onPoint(target) {
    this.wake();
    if (this.panel || this.card || this.controlling || !this.play) return;
    if (this.buttons.contains(target)) this.enterControls();
  }

  /** On the time line: go there. Beside an open panel: close it. Anywhere else: pause or play. */
  onClick(event) {
    if (this.panel) { if (!this.panel.contains(event.target)) this.closePanel(); return; }
    if (this.line.contains(event.target)) {
      const box = this.line.getBoundingClientRect();
      const to = ((event.clientX - box.left) / box.width) * this.duration;
      this.skip(to - (this.target != null ? this.target : this.position));
    } else if (this.play && !this.card) this.toggle();
  }

  makeControls() {
    const list = [button('Pause', () => { if (this.play) this.toggle(); }), button('Start over', () => this.skip(-this.duration)),
      button('Back 2 min', () => this.skip(-120)), button('Subtitles and sound', () => { if (this.source) this.openPanel(); })];
    this.buttons.append(...list.map((b) => b.node));
    return list;
  }

  playLabel() { this.controls[0].node.textContent = this.video.paused ? 'Play' : 'Pause'; }

  enterControls() {
    this.controlling = true;
    this.grid = new Grid([{ items: this.controls }]);
    this.app.focus();
    this.wake();
  }

  leaveControls() {
    this.controlling = false;
    this.grid = null;
    this.app.focus();
  }

  // --- Next episode ---
  /** Runs once the picture is moving, so nothing here delays the start. */
  begun() {
    this.refused = 0;
    if (this.inStream && this.hls) {
      this.streamTextWorked = true;
      if (!this.slowText.includes(this.item.Id)) this.app.save({ slowText: this.slowText.concat(this.item.Id).slice(-50) });
      if (this.hls.subtitleTrack !== 0) this.hls.subtitleTrack = 0; }
    if (this.subtitle && isTextSubtitle(this.subtitle) && this.subtitle !== this.inStream && !this.cues.length && this.fetching !== this.subtitle) this.fetchCues(this.subtitle);
    if (this.asked) return;
    this.asked = true;
    this.nextTimer = setTimeout(() => {
      this.emby.nextEpisode(this.item).then((next) => {
        if (!next || this.leaving) return;
        this.next = next;
        const b = button('Next episode', () => this.playNext());
        this.controls.push(b);
        this.buttons.append(b.node);
      }).catch(() => {}); // Without it the player simply closes at the end.
    }, 3000);
  }

  offerNext() {
    const left = this.duration - this.position;
    if (this.card) {
      if (left > NEXT_AT + 5) this.closeNext(); else this.count.textContent = `Next episode in ${Math.max(0, Math.ceil(left))}`;
      return;
    }
    if (!this.next || this.declined || this.panel || left > NEXT_AT || this.duration < 120) return;
    if (this.controlling) this.leaveControls();
    this.count = el('small', 'dim');
    const row = [button('Play now', () => this.playNext(), 'play'), button('Not now', () => { this.declined = true; this.closeNext(); })];
    this.card = el('div', 'next', [this.count, el('b', 'clip', this.next.Name), el('div', '', row.map((b) => b.node))]);
    this.node.append(this.card);
    this.node.classList.add('ending');
    this.grid = new Grid([{ items: row }]);
    this.app.focus();
    this.offerNext();
  }

  closeNext() {
    this.card.remove();
    this.node.classList.remove('ending');
    this.card = null;
    this.grid = null;
    this.app.focus();
  }

  async playNext() {
    if (this.leaving) return;
    this.leaving = true;
    this.run++;
    this.say('Loading the next episode…');
    await Promise.race([this.stop(), pause(3000)]);
    if (this.app.page === this) this.app.playNext(this.next);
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
    if (this.card) {
      if (name === 'back') { this.declined = true; this.closeNext(); return true; }
      if (['left', 'right', 'ok'].includes(name)) return false;
    } else if (this.controlling) {
      if (name === 'back') { this.hide(); return true; }
      if (name === 'up') { this.leaveControls(); this.wake(); return true; }
      if (['left', 'right', 'ok'].includes(name)) { this.wake(); return false; }
    }
    const repeat = !!(event && event.repeat);
    switch (name) {
      case 'ok': case 'playpause': if (!repeat && this.play) this.toggle(); break;
      case 'play': this.toggle(true); break;
      case 'pause': this.toggle(false); break;
      case 'left': case 'rewind': this.skip(-10, repeat); break;
      case 'right': case 'forward': this.skip(30, repeat); break;
      case 'up': case 'down': if (this.play && !this.card && !this.controlling) this.enterControls(); break;
      case 'stop': case 'back': this.leave(); break;
      default:
    }
    return true;
  }

  // --- Sound and subtitles ---
  openPanel() {
    if (this.controlling) this.leaveControls();
    const option = (label, selected, act) => ({
      node: el('div', `option clip${selected ? ' selected' : ''}`, label), onOk: () => { this.closePanel(); if (!selected) act(); },
    });
    const name = (s) => s.DisplayTitle || s.Language || s.Codec;
    // The viewer's own language first: some files carry forty.
    const own = (s) => s === this.subtitle || s.Language === this.prefs.language;
    const mine = this.subtitles.filter(own).concat(this.subtitles.filter((s) => !own(s)));
    const audio = this.audio.map((s) => option(name(s), s.Index === this.audioIndex, () => { this.audioIndex = s.Index; this.restart(); }));
    const subtitles = [option('Off', !this.subtitle, () => this.chooseSubtitle(null))].concat(mine.map((s) =>
      option(name(s) + (isTextSubtitle(s) ? '' : ' (server must convert)'), this.subtitle === s, () => this.chooseSubtitle(s))));
    const sizes = SIZES.map((size) => option(size, size === this.prefs.size, () => this.remember({ size })));
    const all = subtitles.concat(sizes, audio);
    const inner = el('div', '', [el('h3', '', 'Subtitles'), ...subtitles.map((o) => o.node), el('h3', '', 'Subtitle size'), ...sizes.map((o) => o.node), el('h3', '', 'Sound'), ...audio.map((o) => o.node)]);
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

  get slowText() { return this.app.saved.slowText || []; }

  /** Kept on this TV for the next title. */
  remember(change) {
    this.prefs = { ...this.prefs, ...change };
    this.app.save({ subtitles: this.prefs });
    this.captions.className = `captions ${this.prefs.size}`;
  }

  chooseSubtitle(stream) {
    this.remember(stream && stream.Language ? { on: true, language: stream.Language } : { on: !!stream });
    return this.setSubtitle(stream);
  }

  /**
   * Asks for the whole text at once, which keeps the original file playing. The
   * server must read the entire film for that; when it cannot in time, the
   * stream is reopened with the text delivered in pieces beside the video.
   */
  async fetchCues(stream) {
    this.fetching = stream;
    this.note.textContent = 'Loading subtitles…';
    let cues = [];
    try { cues = parseVtt(await this.emby.subtitle(this.item.Id, this.source.Id, stream.Index)); } catch (error) { /* Handled below. */ }
    if (this.fetching !== stream) return;
    this.fetching = null;
    this.note.textContent = '';
    if (this.subtitle !== stream || this.leaving) return;
    if (cues.length) { this.cues = cues; this.draw(); return; }
    if (!this.play || this.noStreamText) { this.dropSubtitle(); return; }
    this.inStream = stream;
    await this.restart('Adding subtitles…');
  }

  dropSubtitle() {
    this.subtitle = null;
    this.cues = [];
    this.note.textContent = 'Subtitles could not be loaded.';
    setTimeout(() => { this.note.textContent = ''; }, 5000);
  }

  async setSubtitle(stream) {
    const burned = (s) => !!s && !isTextSubtitle(s);
    const swap = !!this.inStream && !!stream && stream !== this.inStream;
    const reload = burned(this.subtitle) || burned(stream) || swap;
    if (swap) this.inStream = burned(stream) ? null : stream;
    this.subtitle = stream;
    this.fetching = null;
    this.note.textContent = '';
    this.cues = stream && stream === this.inStream && !reload ? this.streamCues : [];
    this.draw();
    if (reload) this.restart();
    if (!stream || burned(stream) || stream === this.inStream) return;
    await this.fetchCues(stream);
  }

  async restart(text = 'Loading…') {
    this.run++;
    this.say(text);
    await this.stop();
    if (!this.leaving) this.load();
  }
}
