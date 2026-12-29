// Search: letters on the left, posters on the right. A USB or phone keyboard works too.
import { el, Wall } from './ui.js';
import { Grid } from './focus.js';
import { Nav } from './nav.js';

const KEYS = ['abcdef', 'ghijkl', 'mnopqr', 'stuvwx', 'yz1234', '567890'];
const WAIT = 600; // One request per pause in typing, not per letter.

export class Search {
  constructor(app) {
    this.app = app;
    this.tab = 'search';
    this.scrolls = true;
    this.text = '';
    this.run = 0;
    this.nav = new Nav(app, 'search');
    this.box = el('div', 'query clip');
    this.message = el('div', 'search-message dim');
    this.holder = el('div', 'wall-window');
    const make = (label, onOk) => ({ node: el('div', 'key', label), onOk });
    const rows = KEYS.map((line) => line.split('').map((c) => make(c, () => this.type(c))));
    rows.push([make('Space', () => this.type(' ')), make('Delete', () => this.set(this.text.slice(0, -1))), make('Clear', () => this.set(''))]);
    this.node = el('div', 'page search', [this.nav.node, this.box,
      el('div', 'letters', rows.map((r) => el('div', 'keys', r.map((k) => k.node)))), this.holder, this.message]);
    this.keys = new Grid([this.nav.row].concat(rows.map((items, i) => ({ items, columns: i < KEYS.length }))));
    this.keys.row = 1;
    this.grid = this.keys;
    this.results = new Grid();
    this.set('');
  }

  get grids() { return [this.keys, this.results]; }

  closed() { this.run++; clearTimeout(this.timer); }

  type(c) { if (c !== ' ' || (this.text && !this.text.endsWith(' '))) this.set(this.text + c); }

  set(text) {
    this.text = text;
    this.box.textContent = '';
    this.box.append(text ? el('span', '', text) : el('span', 'dim', 'Movies and shows'), el('i', 'caret'));
    clearTimeout(this.timer);
    const run = ++this.run;
    if (text.trim().length < 2) { this.fill([]); this.message.textContent = text.trim() ? 'Type one more letter.' : 'Type a name with the letters.'; return; }
    this.timer = setTimeout(() => this.find(text.trim(), run), WAIT);
  }

  async find(text, run) {
    this.message.textContent = this.results.rows.length ? '' : 'Searching…';
    try {
      const items = await this.app.emby.search(text);
      if (run !== this.run) return;
      this.fill(items);
      this.message.textContent = items.length ? '' : `Nothing found for “${text}”.`;
    } catch (error) {
      if (run !== this.run) return;
      this.fill([]);
      this.message.textContent = error.message;
    }
  }

  fill(items) {
    this.holder.textContent = '';
    this.wall = new Wall({ emby: this.app.emby, columns: 4, gap: 26, onOk: (i) => this.app.openTitle(i) });
    this.wall.add(items);
    this.holder.append(this.wall.node);
    this.results = new Grid(this.wall.rows);
    if (this.grid !== this.keys) this.grid = items.length ? this.results : this.keys;
    this.wall.show(0);
    if (this.app.page === this) this.app.focus();
  }

  onKey(name, event) {
    if (event && event.key === ' ') { this.type(' '); return true; }
    if (name === 'char') {
      if (event.key && event.key.length === 1) this.type(event.key.toLowerCase());
      return true;
    }
    const to = (grid) => { this.grid = grid; this.app.focus(); return true; };
    const row = this.grid.rows[this.grid.row];
    const at = row.index || 0;
    if (this.grid === this.results) {
      if (name === 'left' && !at) return to(this.keys);
      if (name === 'up' && !this.grid.row) { this.keys.row = 0; return to(this.keys); }
    } else if (this.grid.row > 0 && name === 'right' && at === row.items.length - 1) {
      return this.results.rows.length ? to(this.results) : true;
    }
    return false;
  }

  layout() {
    this.nav.layout();
    if (this.grid === this.results) this.wall.show(this.results.row);
  }
}
