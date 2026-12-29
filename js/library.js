// Everything in one library, as a wall of posters that loads as you go down.
import { button, el, Wall } from './ui.js';
import { Grid } from './focus.js';
import { Nav } from './nav.js';

const COLUMNS = 6;
const PAGE = COLUMNS * 6;
const SORTS = [
  ['Recently added', 'DateCreated', 'Descending'],
  ['A to Z', 'SortName', 'Ascending'],
  ['Newest', 'PremiereDate', 'Descending'],
  ['Top rated', 'CommunityRating', 'Descending'],
];

export class Library {
  constructor(app, library) {
    this.app = app;
    this.library = library;
    this.tab = library.Id;
    this.scrolls = true;
    this.nav = new Nav(app, library.Id);
    this.message = el('div', 'center dim');
    this.sorts = { id: 'sorts', items: SORTS.map((s) => button(s[0], () => this.sort(s))) };
    this.holder = el('div', 'wall-window');
    this.node = el('div', 'page library', [this.nav.node, el('div', 'sorts', this.sorts.items.map((i) => i.node)), this.holder, this.message]);
    this.grid = new Grid([this.nav.row, this.sorts]);
    this.grid.row = 1;
    this.run = 0;
    this.sort(SORTS[0]);
  }

  closed() { this.run++; }

  sort(by) {
    this.by = by;
    this.sorts.items.forEach((item, i) => item.node.classList.toggle('selected', SORTS[i] === by));
    this.run++;
    this.loading = false;
    this.ended = false;
    this.count = 0;
    this.holder.textContent = '';
    this.wall = new Wall({ emby: this.app.emby, columns: COLUMNS, onOk: (i) => this.app.openTitle(i) });
    this.holder.append(this.wall.node);
    this.grid.rows = [this.nav.row, this.sorts];
    this.more();
  }

  async more() {
    if (this.loading || this.ended) return;
    const run = this.run;
    this.loading = true;
    this.retry = false;
    if (!this.count) this.message.textContent = 'Loading…';
    try {
      const items = await this.app.emby.browse(this.library, { sortBy: this.by[1], order: this.by[2], start: this.count, limit: PAGE });
      if (run !== this.run) return;
      this.ended = items.length < PAGE;
      const first = !this.count;
      this.count += items.length;
      this.wall.add(items);
      this.grid.rows = [this.nav.row, this.sorts].concat(this.wall.rows);
      this.message.textContent = this.count ? '' : 'Nothing here yet.';
      // Straight to the posters, unless the viewer has already moved.
      if (first && items.length && this.grid.row === 1 && !this.settled) { this.settled = true; this.grid.row = 2; }
      if (this.app.page === this) this.app.focus();
    } catch (error) {
      if (run !== this.run) return;
      this.retry = true;
      if (!this.count) this.message.textContent = `${error.message} Press OK to try again.`;
    }
    this.loading = false;
  }

  onKey(name) {
    if (name !== 'ok' || !this.retry || this.count) return false;
    if (this.grid.row === 0) return false;
    this.more();
    return true;
  }

  onBack() {
    if (this.grid.row <= 2) return false;
    this.grid.row = 2;
    this.app.focus();
    return true;
  }

  layout() {
    this.nav.layout();
    const at = this.grid.row - 2;
    this.wall.show(Math.max(0, at));
    if (at >= this.wall.rows.length - 3 && this.count) this.more();
  }
}
