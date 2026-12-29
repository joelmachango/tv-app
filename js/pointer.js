// The older VIDAA browser moves a pointer with the remote's arrows instead of
// sending keys. This makes everything work by pointing and pressing OK, with
// arrows on screen to scroll. A real arrow key switches all of it off again.
import { el } from './ui.js';

const HOLD = 700; // Resting on an arrow keeps scrolling at this pace.

export class Pointer {
  constructor(app, stage) {
    this.app = app;
    const arrow = (name, act) => { const node = el('div', `edge ${name}`, name === 'return' ? 'Back' : el('i')); return { name, node, act }; };
    const step = (way, times) => () => {
      const { grid } = app.page;
      let moved = false;
      for (let i = 0; i < times; i++) moved = !!grid && grid.move(way) || moved;
      if (moved) app.focus();
    };
    this.arrows = [arrow('up', step('up', 1)), arrow('down', step('down', 1)), arrow('left', step('left', 4)), arrow('right', step('right', 4)),
      arrow('return', () => app.key('back'))];
    this.node = el('div', 'edges', this.arrows.map((a) => a.node));
    stage.append(this.node);
    this.lastKey = 0;
    this.lastClick = 0;
    document.addEventListener('mousemove', (e) => this.move(e));
    document.addEventListener('click', (e) => this.click(e));
    document.addEventListener('wheel', (e) => this.wheel(e));
  }

  /** Some sets send OK as a key and a click; only the first counts. */
  key(name) {
    if (name === 'ok' && Date.now() - this.lastClick < 400) return false;
    this.lastKey = Date.now();
    if (['left', 'right', 'up', 'down'].includes(name)) this.off();
    return true;
  }

  off() {
    this.on = false;
    clearInterval(this.timer);
    this.over = null;
    this.node.classList.remove('on');
  }

  /** Which arrows this page needs. Called whenever the focus is drawn. */
  update() {
    const { page } = this.app;
    if (!this.on || !page) return;
    const { grid } = page;
    const row = grid && grid.rows[grid.row];
    const can = {
      up: !!page.scrolls && grid.row > 0,
      down: !!page.scrolls && grid.rows.slice(grid.row + 1).some((r) => r.items.length),
      left: !!row && !!row.rail && row.index > 0,
      right: !!row && !!row.rail && row.index < row.items.length - 1,
      return: !!page.wantsBack,
    };
    this.node.classList.add('on');
    this.arrows.forEach((a) => { a.node.style.display = can[a.name] ? '' : 'none'; });
  }

  find(target) {
    const { page } = this.app;
    for (const grid of page.grids || [page.grid]) {
      for (let r = 0; grid && r < grid.rows.length; r++) {
        const i = grid.rows[r].items.findIndex((item) => item.node.contains(target));
        if (i >= 0) return { grid, row: r, index: i };
      }
    }
    return null;
  }

  aim(target) {
    const { app } = this;
    const { page } = app;
    if (page.onPoint) page.onPoint(target);
    const hit = this.find(target);
    if (!hit) return null;
    page.grid = hit.grid;
    hit.grid.row = hit.row;
    hit.grid.rows[hit.row].index = hit.index;
    app.focus(true); // Without scrolling: things must not slide away under the pointer.
    return hit;
  }

  move(event) {
    if (event.clientX === this.x && event.clientY === this.y) return; // The page moved, not the pointer.
    this.x = event.clientX;
    this.y = event.clientY;
    if (!this.app.page) return;
    this.on = true;
    const arrow = this.arrows.find((a) => a.node.contains(event.target));
    if (arrow !== this.over) {
      this.over = arrow;
      clearInterval(this.timer);
      if (arrow && arrow.name !== 'return') this.timer = setInterval(() => { arrow.act(); if (arrow.node.style.display === 'none') { clearInterval(this.timer); this.over = null; } }, HOLD);
    }
    if (arrow) return;
    this.aim(event.target);
    this.update();
  }

  click(event) {
    if (!this.app.page || Date.now() - this.lastKey < 400) return;
    this.lastClick = Date.now();
    this.on = true;
    const arrow = this.arrows.find((a) => a.node.contains(event.target));
    if (arrow) { arrow.act(); this.update(); return; }
    const hit = this.aim(event.target);
    if (hit) hit.grid.current.onOk && hit.grid.current.onOk();
    else if (this.app.page.onClick) this.app.page.onClick(event);
    this.update();
  }

  wheel(event) {
    if (!this.app.page.scrolls || Date.now() - (this.lastWheel || 0) < 250 || !event.deltaY) return;
    this.lastWheel = Date.now();
    this.on = true;
    this.arrows[event.deltaY < 0 ? 0 : 1].act();
  }
}
