// Remote-control codes. VIDAA's Back arrives as 8 on some sets and 461 on
// others; Escape and the space bar are for testing on a computer.
const CODES = {
  37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok',
  8: 'back', 27: 'back', 461: 'back', 10009: 'back',
  415: 'play', 19: 'pause', 463: 'playpause', 179: 'playpause', 32: 'playpause',
  413: 'stop', 412: 'rewind', 417: 'forward',
};

export const keyName = (event) => CODES[event.keyCode] || null;

/**
 * Sends each press to handler(name, event). Some TVs turn Back into a browser
 * "previous page" instead of a key, so that is caught as well.
 */
export function listen(handler) {
  let lastBack = 0;
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const name = keyName(event);
    if (!name) { handler('char', event); return; }
    event.preventDefault();
    if (name === 'back') lastBack = Date.now();
    if (name !== 'back' || !event.repeat) handler(name, event);
  });
  history.pushState({ app: true }, '');
  window.addEventListener('popstate', () => {
    history.pushState({ app: true }, '');
    // One press can arrive both ways; count it once.
    if (Date.now() - lastBack > 300) handler('back');
  });
}
