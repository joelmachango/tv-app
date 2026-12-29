import { button, el, Hero, Rail } from './ui.js';
import { Grid } from './focus.js';

const FRESH_FOR = 5 * 60 * 1000;

export class Home {
  constructor(app) {
    this.app = app;
    this.emby = app.emby;
    this.hero = new Hero(app.emby);
    this.rows = el('div', 'rows');
    this.message = el('div', 'center dim', 'Loading…');
    this.top = { id: 'top', items: [button('Sign out', () => app.ask('Sign out of this TV?', [['Stay', null], ['Sign out', () => app.signOut()]]))] };
    this.node = el('div', 'page', [...this.hero.nodes, el('div', 'window', this.rows),
      el('div', 'bar', [el('div', 'wordmark', app.saved.serverName || 'Emby'), this.top.items[0].node]), this.message]);
    this.grid = new Grid([this.top]);
    this.sections = [];
    this.loadedAt = 0;
  }

  shown(returning) {
    // Coming back from a film only the personal rows can have changed.
    if (!returning || Date.now() - this.loadedAt > FRESH_FOR) this.load(true);
    else if (this.app.changed) this.load(false);
    this.app.changed = false;
  }

  closed() { this.gone = true; }

  async load(everything) {
    const wide = (id, title, load) => ({ id, title, shape: 'wide', load });
    const personal = [
      wide('resume', 'Continue Watching', () => this.emby.resume()),
      wide('next', 'Next Up', () => this.emby.nextUp()),
    ];
    try {
      await Promise.all(personal.map((s) => this.fill(s)));
      if (everything) {
        const libraries = await this.emby.libraries();
        // One library at a time: the first rows are already on screen.
        for (const library of libraries) {
          if (this.gone) return;
          await this.fill({ id: `latest-${library.Id}`, title: `Recently Added in ${library.Name}`, shape: 'tall', load: () => this.emby.latest(library.Id) });
        }
        this.loadedAt = Date.now();
      }
      if (!this.sections.some((s) => s.rail)) this.say('Nothing to show yet. Titles you start watching appear here.');
    } catch (error) {
      if (!this.gone && !this.sections.some((s) => s.rail)) this.say(`${error.message} Press OK to try again.`, true);
    }
  }

  say(text, retry) {
    this.message.textContent = text;
    this.retry = retry;
  }

  onKey(name) {
    if (name === 'ok' && this.retry) { this.retry = false; this.say('Loading…'); this.load(true); return true; }
    return false;
  }

  async fill(section) {
    const items = await section.load();
    if (this.gone) return;
    const rail = items.length ? new Rail({ ...section, items, emby: this.emby, onOk: (i) => this.app.openTitle(i), onFocus: (i) => this.hero.show(i) }) : null;
    const old = this.sections.find((s) => s.id === section.id);
    if (old) old.rail = rail; else this.sections.push({ id: section.id, rail });
    const order = (s) => (s.id === 'resume' ? 0 : s.id === 'next' ? 1 : 2);
    this.sections.sort((a, b) => order(a) - order(b));
    const first = !this.rows.childNodes.length;
    this.rows.textContent = '';
    let y = 0;
    this.rails = this.sections.filter((s) => s.rail).map((s) => s.rail);
    this.rails.forEach((r) => { r.top = y; r.node.style.top = `${y}px`; y += r.height + 30; this.rows.append(r.node); });
    if (this.rails.length) this.message.textContent = '';
    this.grid.replace([this.top].concat(this.rails.map((r) => r.row)));
    if (first && this.rails.length) this.grid.row = 1;
    if (this.app.page === this) this.app.focus(); else this.layout();
  }

  layout() {
    const at = Math.max(0, this.grid.row - 1);
    if (!this.rails || !this.rails.length) return;
    this.rows.style.transform = `translateY(${-this.rails[at].top}px)`;
    this.rails.forEach((r, i) => r.show(i >= at - 1 && i <= at + 1));
  }
}
