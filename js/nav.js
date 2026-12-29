// The menu along the top of Home, Search and each library.
import { el } from './ui.js';

export class Nav {
  constructor(app, current) {
    this.app = app;
    this.current = current;
    this.list = el('div', 'nav-list');
    this.node = el('div', 'nav', [el('div', 'wordmark', app.saved.serverName || 'Emby'), el('div', 'nav-window', this.list)]);
    this.row = { id: 'nav', index: 0, items: [] };
    this.draw();
  }

  draw() {
    const { app } = this;
    const entry = (id, label, onOk) => ({ id, node: el('div', `tab${id === this.current ? ' selected' : ''}`, label), onOk: onOk || (() => app.go(id)) });
    const items = [entry('search', 'Search'), entry('home', 'Home')]
      .concat((app.libraries || []).map((l) => entry(l.Id, l.Name)))
      .concat([entry('out', 'Sign out', () => app.ask('Sign out of this TV?', [['Stay', null], ['Sign out', () => app.signOut()]]))]);
    this.list.textContent = '';
    this.list.append(...items.map((i) => i.node));
    this.row.items = items;
    this.row.index = Math.max(0, items.findIndex((i) => i.id === this.current));
  }

  layout() {
    const node = this.row.items[this.row.index].node;
    const room = this.list.parentNode.offsetWidth;
    this.list.style.transform = `translateX(${-Math.max(0, node.offsetLeft + node.offsetWidth - room)}px)`;
  }
}
