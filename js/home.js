import { button, el, Hero, Rail } from './ui.js';
import { Grid } from './focus.js';
import { Nav } from './nav.js';
import { seconds } from './format.js';

const FRESH_FOR = 5 * 60 * 1000;

export class Home {
  constructor(app) {
    this.app = app;
    this.emby = app.emby;
    this.tab = 'home';
    this.scrolls = true;
    this.hero = new Hero(app.emby);
    this.nav = new Nav(app, 'home');
    this.rows = el('div', 'rows');
    this.message = el('div', 'center dim', 'Loading…');
    this.actions = el('div', 'actions');
    this.featured = { id: 'featured', items: [] };
    this.node = el('div', 'page home lead', [...this.hero.nodes, this.actions, el('div', 'window', this.rows), this.nav.node, this.message]);
    this.grid = new Grid([this.nav.row]);
    this.sections = [];
    this.rails = [];
    this.loadedAt = 0;
  }

  shown(returning) {
    // Coming back from a film only the personal rows can have changed.
    if (!returning || Date.now() - this.loadedAt > FRESH_FOR) this.load(true);
    else if (this.app.changed) this.load(false);
    this.app.changed = false;
  }

  /** While the big title shows its buttons, pointing at a card must not change it. */
  keepsHero() { return this.node.classList.contains('lead') && this.grid.row > 1; }

  closed() { this.gone = true; }

  async load(everything) {
    try {
      // Both together, so the big title at the top does not change under the viewer.
      const [resume, next] = await Promise.all([this.emby.resume(), this.emby.nextUp()]);
      if (this.gone) return;
      this.fill({ id: 'resume', title: 'Continue Watching', shape: 'wide' }, resume);
      this.fill({ id: 'next', title: 'Next Up', shape: 'wide' }, next);
      if (everything) {
        const libraries = await this.emby.libraries();
        if (this.gone) return;
        this.app.libraries = libraries;
        const { row } = this.nav;
        const on = row.items[row.index].id;
        this.nav.draw();
        row.index = Math.max(0, row.items.findIndex((i) => i.id === on));
        if (this.app.page === this) this.app.focus();
        // One library at a time: the first rows are already on screen.
        for (const library of libraries) {
          const items = await this.emby.latest(library.Id);
          if (this.gone) return;
          this.fill({ id: `latest-${library.Id}`, title: `New in ${library.Name}`, shape: 'tall' }, items);
        }
        this.loadedAt = Date.now();
      }
      if (!this.rails.length) this.say('Nothing to show yet. Titles you start watching appear here.');
    } catch (error) {
      if (!this.gone && !this.rails.length) this.say(`${error.message} Press OK to try again.`, true);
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

  /** Back goes to the top first, then offers to close the app. */
  onBack() {
    if (this.grid.row <= 1) return false;
    this.grid.row = 1;
    this.app.focus();
    return true;
  }

  fill(section, items) {
    const rail = items.length ? new Rail({ ...section, items, emby: this.emby, onOk: (i) => this.app.openTitle(i), onFocus: (i) => this.hero.show(i) }) : null;
    const old = this.sections.find((s) => s.id === section.id);
    if (old) old.rail = rail; else this.sections.push({ id: section.id, rail });
    const first = !this.rails.length;
    this.rows.textContent = '';
    let y = 0;
    this.rails = this.sections.filter((s) => s.rail).map((s) => s.rail);
    this.rails.forEach((r) => { r.top = y; r.node.style.top = `${y}px`; y += r.height + 30; this.rows.append(r.node); });
    if (this.rails.length) { this.message.textContent = ''; this.feature(this.rails[0].row.items[0].item); }
    this.grid.replace([this.nav.row].concat(this.rails.length ? [this.featured] : [], this.rails.map((r) => r.row)));
    if (first && this.rails.length) this.grid.row = 1;
    if (this.app.page === this) this.app.focus(); else this.layout();
  }

  /** The big title at the top: what you were watching, or else the newest. */
  feature(item) {
    if (this.lead === item) return;
    this.lead = item;
    const at = item.UserData ? seconds(item.UserData.PlaybackPositionTicks) : 0;
    const items = [button('More info', () => this.app.openTitle(item))];
    if (item.Type !== 'Series') items.unshift(button(at ? 'Resume' : 'Play', () => this.app.play(item, { start: at }), 'play'));
    items.forEach((i) => { i.onFocus = () => this.hero.show(item); });
    this.featured.items = items;
    this.actions.textContent = '';
    this.actions.append(...items.map((i) => i.node));
  }

  layout() {
    this.nav.layout();
    if (!this.rails.length) return;
    this.node.classList.toggle('lead', this.grid.row <= 1);
    const at = Math.max(0, this.grid.row - 2);
    this.rows.style.transform = `translateY(${-this.rails[at].top}px)`;
    this.rails.forEach((r, i) => r.show(i >= at - 1 && i <= at + 1));
  }
}
