import { Emby, normalizeServer } from './emby.js';
import { Grid } from './focus.js';
import { listen } from './keys.js';
import { Pointer } from './pointer.js';
import { button, el } from './ui.js';
import { SignIn } from './signin.js';
import { Home } from './home.js';
import { Title } from './title.js';
import { Player } from './player.js';
import { Library } from './library.js';
import { Search } from './search.js';

const STORE = 'silo-emby';
const stage = document.getElementById('stage');

function read() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; }
}

/**
 * Pages sit on a stack. Each has `node`, optional `onKey(name, event)` (true
 * when it used the key), `onBack()`, `shown(returning)` and `closed()`.
 */
class App {
  constructor() {
    this.saved = read();
    // #server=…&user=… (never sent to the host) or ?server=… fills in the sign-in form, so only the password is typed on the TV.
    if (!this.saved.token) {
      const given = new URLSearchParams(location.hash.slice(1) || location.search);
      if (given.get('server')) this.saved.server = given.get('server');
      if (given.get('user')) this.saved.userName = given.get('user');
    }
    if (!this.saved.deviceId) {
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      this.save({ deviceId: `vidaa-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}` });
    }
    this.pages = [];
    this.focused = null;
    this.pointer = new Pointer(this, stage);
    listen((name, event) => { if (this.pointer.key(name)) this.key(name, event); });
    const fit = () => { stage.style.transform = `scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`; };
    window.addEventListener('resize', fit);
    fit();
  }

  save(change) {
    this.saved = { ...this.saved, ...change };
    try { localStorage.setItem(STORE, JSON.stringify(this.saved)); } catch (e) { /* private window: sign in again next time */ }
  }

  get page() { return this.pages[this.pages.length - 1]; }

  start() {
    if (this.saved.token) { this.connect(); this.reset(new Home(this)); } else this.reset(new SignIn(this));
  }

  connect() {
    const { server, deviceId, token, userId } = this.saved;
    this.emby = new Emby({ server, deviceId, token, userId });
    this.emby.onSignedOut = () => this.forget('Please sign in again.');
  }

  /** Checks the server and signs in. The password is used once and never stored. */
  async signIn(address, name, password) {
    const server = normalizeServer(address);
    const emby = new Emby({ server, deviceId: this.saved.deviceId });
    const info = await emby.publicInfo();
    const reply = await emby.signIn(name, password);
    this.save({ server, serverName: info.ServerName || 'Emby', userName: reply.User.Name, token: emby.token, userId: emby.userId });
    this.connect();
    this.reset(new Home(this));
  }

  signOut() {
    this.emby.onSignedOut = null;
    this.emby.signOut().catch(() => {});
    this.forget();
  }

  forget(message) {
    this.libraries = null;
    this.save({ token: null, userId: null });
    this.reset(new SignIn(this, message));
  }

  reset(page) {
    while (this.pages.length) this.drop();
    this.open(page);
  }

  open(page) {
    // Covered pages are hidden, so the TV does not paint them behind a film.
    if (this.page && !page.overlay) this.page.node.style.visibility = 'hidden';
    this.pages.push(page);
    stage.insertBefore(page.node, this.pointer.node);
    if (page.shown) page.shown(false);
    this.focus();
  }

  drop() {
    const page = this.pages.pop();
    page.node.remove();
    if (page.closed) page.closed();
  }

  close() {
    this.drop();
    this.page.node.style.visibility = '';
    if (this.page.shown) this.page.shown(true);
    this.focus();
  }

  openTitle(item) { this.open(new Title(this, item)); }
  /** Menu at the top. Home stays underneath, so Back always returns to it. */
  go(id) {
    if (this.page.tab === id) { if (this.page.grid.move('down')) this.focus(); return; }
    if (id === 'home') { this.close(); return; }
    if (this.pages.length > 1) this.drop();
    this.open(id === 'search' ? new Search(this) : new Library(this, this.libraries.find((l) => l.Id === id)));
  }

  /** Swaps the player for the next episode's. */
  playNext(item) { this.drop(); this.play(item, { start: 0 }); }

  play(item, options) { this.open(new Player(this, item, options)); }

  ask(message, choices) {
    const row = { items: choices.map(([label, action]) => button(label, () => { this.close(); if (action) action(); })) };
    const box = el('div', 'center', [message, el('div', 'buttons', row.items.map((i) => i.node))]);
    this.open({ node: el('div', 'dialog', box), overlay: true, grid: new Grid([row]) });
  }

  onExit() {
    this.ask('Close the app?', [['Stay', null], ['Close', () => {
      window.close();
      // A normal browser tab refuses to close itself.
      setTimeout(() => this.ask('Press Home on the remote to leave.', [['OK', null]]), 400);
    }]]);
  }

  /** Marks the focused item and tells the page. Pointing at it (`still`) never scrolls. */
  focus(still) {
    const page = this.page;
    const item = page && page.grid && page.grid.current;
    if (this.focused && (!item || this.focused !== item.node)) this.focused.classList.remove('focus');
    this.focused = item ? item.node : null;
    if (item) {
      item.node.classList.add('focus');
      if (item.onFocus && !(still && page.keepsHero && page.keepsHero())) item.onFocus();
      if (page.layout && !still) page.layout();
    }
    this.pointer.update();
  }

  key(name, event) {
    const page = this.page;
    if (!page) return;
    if (page.onKey && page.onKey(name, event)) return;
    if (name === 'back') {
      if (page.onBack && page.onBack()) return;
      if (this.pages.length > 1) this.close(); else this.onExit();
    } else if (page.grid && ['left', 'right', 'up', 'down'].includes(name)) {
      if (page.grid.move(name)) this.focus();
    } else if (name === 'ok' && !(event && event.repeat)) {
      const item = page.grid && page.grid.current;
      if (item && item.onOk) item.onOk();
    }
  }
}

new App().start();
