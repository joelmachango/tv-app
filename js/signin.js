// Sign-in with its own on-screen keyboard: VIDAA versions differ in whether
// theirs opens for a web app. A USB or phone keyboard also works.
import { el } from './ui.js';
import { Grid } from './focus.js';

const LAYOUTS = {
  abc: ['1234567890', 'qwertyuiop', 'asdfghjkl-', 'zxcvbnm.:/'],
  '#+=': ['1234567890', '!@#$%^&*()', '+=~`\'"<>[]', '{}|\\?;:,._'],
};

export class SignIn {
  constructor(app, message) {
    this.app = app;
    this.fields = [
      { label: 'Server address', value: app.saved.server || '' },
      { label: 'User name', value: app.saved.userName || '' },
      { label: 'Password', value: '', secret: true },
    ];
    this.active = this.fields.findIndex((f) => !f.value);
    this.upper = false;
    this.layoutName = 'abc';
    const form = el('div', 'fields');
    this.fields.forEach((f, i) => {
      f.text = el('div', 'clip');
      f.node = el('div', 'field', [el('small', '', f.label), f.text]);
      f.onOk = () => { this.active = i; this.draw(); this.grid.row = this.keyRow; this.app.focus(); };
      form.append(f.node);
    });
    this.submit = { node: el('div', 'pill', 'Sign in'), onOk: () => this.send() };
    this.error = el('div', 'error', message || '');
    form.append(this.submit.node, this.error);
    this.board = el('div', 'keyboard');
    this.node = el('div', 'page sign-in', [
      el('h1', '', 'Sign in to Emby'),
      el('p', 'dim', 'Use the same user name and password as in the Emby app.'), form, this.board]);
    this.grid = new Grid();
    this.build();
    this.grid.row = this.keyRow;
    this.draw();
  }

  build() {
    this.board.textContent = '';
    const make = (label, onOk) => ({ node: el('div', 'key', label), onOk });
    const rows = LAYOUTS[this.layoutName].map((line) => line.split('').map((c) => {
      const out = this.upper ? c.toUpperCase() : c;
      return make(out, () => this.type(out));
    }));
    rows.push([
      make(this.upper ? 'abc' : 'ABC', () => { this.upper = !this.upper; this.rebuild(); }),
      make(this.layoutName === 'abc' ? '#+=' : 'abc', () => { this.layoutName = this.layoutName === 'abc' ? '#+=' : 'abc'; this.rebuild(); }),
      make('Space', () => this.type(' ')),
      make('Delete', () => this.erase()),
      make('Next', () => this.next()),
    ]);
    rows.forEach((keys) => this.board.append(el('div', 'keys', keys.map((k) => k.node))));
    // Fields come first in the list; left from the keyboard's first column returns to them.
    this.keyRow = this.fields.length + 1;
    this.grid.rows = this.fields.map((f) => ({ items: [f] })).concat([{ items: [this.submit] }],
      rows.map((items, i) => ({ items, columns: i < 4 })));
  }

  rebuild() {
    const { row, rows } = this.grid;
    const index = rows[row].index;
    this.build();
    this.grid.row = row;
    this.grid.rows[row].index = index;
    this.app.focus();
  }

  draw() {
    this.fields.forEach((f, i) => {
      f.text.textContent = (f.secret ? '•'.repeat(f.value.length) : f.value) + (i === this.active ? '|' : '');
      f.node.classList.toggle('active', i === this.active);
    });
  }

  type(text) { this.fields[this.active].value += text; this.draw(); }
  erase() { const f = this.fields[this.active]; f.value = f.value.slice(0, -1); this.draw(); }

  next() {
    if (this.active < this.fields.length - 1) { this.active++; this.draw(); } else { this.grid.row = this.fields.length; this.app.focus(); }
  }

  onKey(name, event) {
    // A real keyboard types straight into the active field.
    if (event && event.key === ' ') { this.type(' '); return true; }
    if (name === 'char') {
      if (event.key && event.key.length === 1) this.type(event.key);
      return true;
    }
    if (event && event.key === 'Backspace' && this.fields[this.active].value) { this.erase(); return true; }
    const onKeys = this.grid.row >= this.keyRow;
    if (name === 'left' && onKeys && !(this.grid.rows[this.grid.row].index)) {
      this.grid.row = this.active; this.app.focus(); return true;
    }
    if (name === 'right' && !onKeys) { this.grid.row = this.keyRow; this.app.focus(); return true; }
    if (name === 'up' && this.grid.row === this.keyRow) return true;
    if (name === 'down' && this.grid.row === this.fields.length) return true;
    return false;
  }

  async send() {
    if (this.busy) return;
    const [server, name, password] = this.fields.map((f) => f.value);
    if (!server.trim() || !name.trim()) { this.error.textContent = 'Enter the server address and your user name.'; return; }
    this.busy = true;
    this.error.textContent = 'Signing in…';
    try {
      await this.app.signIn(server, name.trim(), password);
    } catch (error) {
      this.error.textContent = error.status === 401 ? 'Wrong user name or password.' : `${error.message} Check the address.`;
    }
    this.busy = false;
  }
}
