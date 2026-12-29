// Remote navigation: a page is a list of rows, each a list of items. Up and
// down change row (each row remembers its place), left and right move in it.
export class Grid {
  constructor(rows = []) { this.rows = rows; this.row = 0; }

  get current() { const r = this.rows[this.row]; return r && r.items[r.index || 0]; }

  /** Returns true when the focus moved. */
  move(direction) {
    const row = this.rows[this.row];
    if (!row) return false;
    if (direction === 'left' || direction === 'right') {
      const next = (row.index || 0) + (direction === 'right' ? 1 : -1);
      if (next < 0 || next >= row.items.length) return false;
      row.index = next;
      return true;
    }
    const step = direction === 'down' ? 1 : -1;
    for (let i = this.row + step; i >= 0 && i < this.rows.length; i += step) {
      if (!this.rows[i].items.length) continue;
      // Grids of equal cells (the keyboard) keep the column when changing row.
      if (this.rows[i].columns && row.columns) {
        this.rows[i].index = Math.min(this.rows[i].items.length - 1, row.index || 0);
      }
      this.row = i;
      return true;
    }
    return false;
  }

  /** Swaps the rows but keeps the focus on the same row id where it still exists. */
  replace(rows) {
    const old = this.rows[this.row];
    const oldIndex = {};
    this.rows.forEach((r) => { if (r.id) oldIndex[r.id] = r.index || 0; });
    rows.forEach((r) => { if (r.id in oldIndex) r.index = Math.min(oldIndex[r.id], Math.max(0, r.items.length - 1)); });
    const same = old ? rows.findIndex((r) => r.id && r.id === old.id && r.items.length) : -1;
    this.rows = rows;
    this.row = same >= 0 ? same : Math.max(0, rows.findIndex((r) => r.items.length));
  }
}
