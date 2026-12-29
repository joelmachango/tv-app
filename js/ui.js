// DOM helpers and the card rows shared by Home and the title page.
import { episodeLabel, metaLine, progress } from './format.js';

export function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  // Text only: titles come from the server and are never treated as HTML.
  if (content != null) (Array.isArray(content) ? content : [content]).forEach((c) => c != null && node.append(c));
  return node;
}

export const button = (label, onOk, kind) => ({ node: el('div', `pill${kind ? ` ${kind}` : ''}`, label), onOk });

const GAP = 40;
const WIDE = { name: 'wide', width: 360, height: 370 };
const TALL = { name: 'tall', width: 260, height: 560 };
const WALL_STEP = 510;

function drawCard(emby, item, shape) {
  const art = el('div', 'art');
  const episode = item.Type === 'Episode';
  const label = episode ? episodeLabel(item) : '';
  const source = shape === TALL ? emby.poster(item) : emby.still(item);
  if (!source) art.append(el('div', 'missing', item.SeriesName || item.Name));
  if (label) art.append(el('div', 'tag', label));
  const done = progress(item);
  if (done) {
    const bar = el('i');
    bar.style.width = `${done * 100}%`;
    art.append(el('div', 'watched', bar));
  } else if (item.UserData && item.UserData.Played) art.append(el('div', 'done', '✓'));
  const node = el('div', 'card', [art,
    el('div', 'title clip', shape.titles === 'episode' ? item.Name : item.SeriesName || item.Name),
    el('div', 'sub dim clip', shape.titles === 'episode' ? metaLine({ ...item, Type: '' }).replace(/^\d{4} · /, '')
      : episode ? item.Name : String(item.ProductionYear || ''))]);
  return { node, art, source, item, loaded: false };
}

/** One horizontal rail. Pictures load only close to what is on screen. */
export class Rail {
  constructor({ id, title, items, shape = 'wide', titles, emby, onOk, onFocus }) {
    this.shape = { ...(shape === 'tall' ? TALL : WIDE), titles };
    const base = shape === 'tall' ? TALL : WIDE;
    this.cards = items.map((item) => drawCard(emby, item, titles ? this.shape : base));
    this.track = el('div', 'track');
    this.cards.forEach((c, i) => { c.node.style.left = `${i * (base.width + GAP)}px`; this.track.append(c.node); });
    this.node = el('section', `row ${base.name}`, [title ? el('h2', '', title) : null, this.track]);
    this.height = base.height + (title ? 0 : -40);
    this.row = { id, index: 0, rail: true, items: this.cards.map((c) => ({ node: c.node, onOk: () => onOk(c.item), onFocus: () => onFocus && onFocus(c.item), item: c.item })) };
  }

  show(near) {
    const step = this.shape.width + GAP;
    const index = this.row.index || 0;
    const perPage = Math.floor(1840 / step);
    const max = Math.max(0, this.cards.length - perPage);
    this.track.style.transform = `translateX(${-Math.min(index, max) * step}px)`;
    if (!near) return;
    const first = Math.min(index, max);
    this.cards.forEach((c, i) => {
      if (c.loaded || !c.source || i < first - 1 || i > first + perPage + 1) return;
      c.loaded = true;
      c.art.style.backgroundImage = `url("${c.source}")`;
    });
  }
}

/** Rows of posters. Far rows are hidden and give their pictures back to the TV. */
export class Wall {
  constructor({ emby, columns, gap = GAP, onOk }) {
    Object.assign(this, { emby, columns, gap, onOk, rows: [], lines: [], node: el('div', 'wall tall') });
  }

  add(items) {
    for (let i = 0; i < items.length; i += this.columns) {
      const cards = items.slice(i, i + this.columns).map((item) => drawCard(this.emby, item, TALL));
      cards.forEach((c, n) => { c.node.style.left = `${n * (TALL.width + this.gap)}px`; });
      const line = el('div', 'wall-row', cards.map((c) => c.node));
      line.style.top = `${this.lines.length * WALL_STEP}px`;
      this.node.append(line);
      this.lines.push({ line, cards });
      this.rows.push({ index: 0, columns: true, items: cards.map((c) => ({ node: c.node, item: c.item, onOk: () => this.onOk(c.item) })) });
    }
  }

  show(at) {
    this.node.style.transform = `translateY(${-at * WALL_STEP}px)`;
    this.lines.forEach(({ line, cards }, i) => {
      const near = i >= at - 1 && i <= at + 2;
      line.style.display = near ? '' : 'none';
      cards.forEach((c) => {
        if (near === c.loaded || !c.source) return;
        c.loaded = near;
        c.art.style.backgroundImage = near ? `url("${c.source}")` : '';
      });
    });
  }
}

/** The artwork, name and facts about one title. */
export class Hero {
  constructor(emby) {
    this.emby = emby;
    this.art = el('div', 'backdrop');
    this.name = el('div', 'name');
    this.meta = el('div', 'meta');
    this.about = el('div', 'about dim');
    this.nodes = [this.art, el('div', 'shade'), el('div', 'hero', [this.name, this.meta, this.about])];
    this.timer = null;
  }

  show(item) {
    if (this.item === item) return;
    this.item = item;
    const title = item.SeriesName || item.Name;
    const write = (child) => { this.name.textContent = ''; this.name.append(child); };
    write(el('span', '', title));
    this.meta.textContent = '';
    if (item.OfficialRating) this.meta.append(el('span', 'chip', item.OfficialRating));
    this.meta.append(el('span', 'dim clip', metaLine(item)));
    this.about.textContent = item.Overview || '';
    this.art.classList.remove('on');
    clearTimeout(this.timer);
    // Artwork waits until the viewer stops, so scrolling costs the server nothing.
    this.timer = setTimeout(() => {
      const load = (url, done) => {
        if (!url) return;
        const picture = new Image();
        picture.onload = () => { if (this.item === item) done(picture); };
        picture.src = url;
      };
      load(this.emby.backdrop(item), (p) => { this.art.style.backgroundImage = `url("${p.src}")`; this.art.classList.add('on'); });
      load(this.emby.logo(item), (p) => { p.alt = title; write(p); });
    }, 350);
  }
}
