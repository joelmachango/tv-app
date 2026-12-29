import { button, el, Hero, Rail } from './ui.js';
import { Grid } from './focus.js';
import { clock, episodeLabel, seconds } from './format.js';

/** A film, or a show with its seasons and episodes. An episode opens its show. */
export class Title {
  constructor(app, item) {
    this.app = app;
    this.emby = app.emby;
    this.start = item;
    this.wantsBack = true;
    this.hero = new Hero(app.emby);
    this.hero.show(item);
    this.actions = el('div', 'actions');
    this.credits = el('div', 'credits dim');
    this.seasonBar = el('div', 'seasons');
    this.window = el('div', 'window');
    this.node = el('div', 'page title-page', [...this.hero.nodes, this.actions, this.credits, this.seasonBar, this.window]);
    this.grid = new Grid();
    this.isShow = item.Type === 'Series' || item.Type === 'Episode' || item.Type === 'Season';
    this.lists = {};
  }

  closed() { this.gone = true; }

  shown(returning) {
    if (returning && !this.app.changed) return;
    this.lists = {};
    this.load(returning).catch((error) => {
      if (this.gone) return;
      this.credits.textContent = error.message;
      if (this.item) return;
      this.setActions([button('Try again', () => { this.credits.textContent = ''; this.load(); })]);
    });
  }

  setActions(items) {
    this.actions.textContent = '';
    this.actions.append(...items.map((i) => i.node));
    this.buttons = { id: 'actions', items };
    this.rebuild();
  }

  rebuild() {
    const rows = [this.buttons, this.seasonRow, this.rail && this.rail.row].filter(Boolean);
    this.grid.replace(rows);
    if (this.app.page === this) this.app.focus();
  }

  async load(returning) {
    if (!this.isShow) {
      this.item = await this.emby.item(this.start.Id);
      if (this.gone) return;
      this.hero.show(this.item);
      this.playButtons(this.item);
      const people = (type) => (this.item.People || []).filter((p) => p.Type === type).slice(0, 5).map((p) => p.Name).join(', ');
      this.credits.textContent = '';
      [['Starring', people('Actor')], ['Directed by', people('Director')]].forEach(([label, names]) => {
        if (names) this.credits.append(el('div', 'clip', `${label} ${names}`));
      });
      return;
    }
    const seriesId = this.start.Type === 'Series' ? this.start.Id : this.start.SeriesId;
    const wanted = returning ? null : this.start.Type === 'Episode' ? this.start : null;
    const [seasons, next] = await Promise.all([this.emby.seasons(seriesId), wanted ? [wanted] : this.emby.nextUp(seriesId)]);
    if (this.gone) return;
    this.item = next[0] || this.item || this.start;
    this.seriesId = seriesId;
    // Nothing watched yet: open the first real season, not the specials.
    const find = (test) => seasons.findIndex(test);
    const current = [find((s) => s.Id === this.item.SeasonId), find((s) => s.IndexNumber > 0), 0].find((i) => i >= 0);
    this.seasonBar.textContent = '';
    this.seasonRow = seasons.length ? { id: 'seasons', index: current, items: seasons.map((s) => {
      const b = button(s.Name, () => this.season(s));
      b.season = s;
      b.onFocus = () => this.later(s);
      this.seasonBar.append(b.node);
      return b;
    }) } : null;
    if (!seasons.length) { this.credits.textContent = 'No episodes yet.'; return; }
    const episodes = await this.season(seasons[current], next[0] && next[0].Id);
    if (this.gone) return;
    const target = next[0] || episodes[0];
    if (!target) return;
    this.playButtons(target);
    this.hero.show(target);
    if (!returning) { this.grid.row = 0; if (this.app.page === this) this.app.focus(); }
  }

  /** Loads a season once the viewer rests on it, not for each one passed. */
  later(season) {
    clearTimeout(this.timer);
    if (this.shownSeason !== season.Id) this.timer = setTimeout(() => this.season(season).catch(() => {}), 400);
  }

  async season(season, episodeId) {
    clearTimeout(this.timer);
    this.shownSeason = season.Id;
    this.seasonRow.items.forEach((b) => b.node.classList.toggle('selected', b.season.Id === season.Id));
    const episodes = this.lists[season.Id] || (this.lists[season.Id] = await this.emby.episodes(this.seriesId, season.Id));
    if (this.gone || this.shownSeason !== season.Id) return episodes;
    this.window.textContent = '';
    this.rail = new Rail({ id: `season-${season.Id}`, items: episodes, titles: 'episode', emby: this.emby,
      onOk: (e) => this.play(e), onFocus: (e) => this.hero.show(e) });
    const at = episodes.findIndex((e) => e.Id === episodeId);
    this.rail.row.index = Math.max(0, at);
    this.window.append(this.rail.node);
    this.rebuild();
    this.rail.show(true);
    return episodes;
  }

  playButtons(item) {
    const at = item.UserData ? seconds(item.UserData.PlaybackPositionTicks) : 0;
    const name = item.Type === 'Episode' ? ` ${episodeLabel(item)}` : '';
    const items = at
      ? [button(`Resume${name} from ${clock(at)}`, () => this.play(item), 'play'), button('Start over', () => this.play(item, 0))]
      : [button(`Play${name}`, () => this.play(item), 'play')];
    const played = !!(item.UserData && item.UserData.Played);
    items.push(button(played ? 'Mark unwatched' : 'Mark watched', () => this.mark(item, !played)));
    items.forEach((i) => { i.onFocus = () => this.hero.show(item); });
    this.setActions(items);
  }

  play(item, from) {
    const start = from != null ? from : item.UserData ? seconds(item.UserData.PlaybackPositionTicks) : 0;
    this.app.play(item, { start });
  }

  async mark(item, played) {
    if (this.marking) return;
    this.marking = true;
    try {
      await this.emby.setPlayed(item.Id, played);
      this.app.changed = true;
      this.shown(true);
      // Home still has to refresh its rows after this page has.
      this.app.changed = true;
    } catch (error) { this.credits.textContent = error.message; }
    this.marking = false;
  }

  layout() {
    if (this.seasonRow) {
      const focused = this.seasonRow.items[this.seasonRow.index || 0].node;
      this.seasonBar.style.transform = `translateX(${-Math.max(0, focused.offsetLeft - 1200)}px)`;
    }
    if (this.rail) this.rail.show(true);
  }
}
