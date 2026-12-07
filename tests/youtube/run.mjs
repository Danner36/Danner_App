// Pure checks for the YouTube module: the page script parses, installs on youtube.com hosts
// only, and prunes ads, posts, Playables, Mixes, and the watch-history shelf from parsed data while
// keeping ordinary videos; and the navigation rules.
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { isAllowedYouTubeUrl, shortsWatchUrl } from '../../app/youtube/navigation.ts';
import { YOUTUBE_SHIELD } from '../../app/youtube/shieldInjection.ts';

new vm.Script(YOUTUBE_SHIELD, { filename: 'shieldInjection.js' });

function element() {
  return {
    addEventListener() {},
    appendChild() {},
    classList: { contains: () => false },
    getAttribute: () => null,
    getBoundingClientRect: () => ({ height: 0 }),
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    style: { setProperty() {} },
  };
}

// Runs the script in a page stub on `hostname` and returns that page's window.
function pageOn(hostname) {
  const document = {
    ...element(),
    documentElement: element(),
    getElementById: () => null,
    head: element(),
    createElement: element,
    readyState: 'loading',
    scripts: [],
  };
  const window = {
    Event: class {},
    JSON: { parse: JSON.parse, stringify: JSON.stringify },
    Promise,
    Response: class {},
    URL,
    XMLHttpRequest: class {},
    document,
    fetch: async () => ({ ok: true }),
    history: { pushState() {}, replaceState() {} },
    location: { hostname, href: `https://${hostname}/`, pathname: '/', search: '' },
    navigator: {},
    setInterval: () => 0,
    setTimeout: () => 0,
  };
  window.window = window;
  window.addEventListener = () => {};
  const context = vm.createContext(window);
  vm.runInContext('var JSON = window.JSON, document = window.document, location = window.location, history = window.history, navigator = window.navigator;', context);
  vm.runInContext(YOUTUBE_SHIELD, context);
  return window;
}

const elsewhere = pageOn('accounts.google.com');
assert.equal(elsewhere.__DANNER_YT_SHIELD__, undefined, 'the script does nothing off youtube.com');

const page = pageOn('m.youtube.com');
assert.ok(page.__DANNER_YT_SHIELD__, 'the script installs on m.youtube.com');
assert.equal(page.__DANNER_YT_SHIELD__.early, true, 'started before any page script');

const video = (id) => ({ richItemRenderer: { content: { videoRenderer: { videoId: id } } } });
const shelf = (title, items, extra = {}) => ({
  richSectionRenderer: { content: { richShelfRenderer: { contents: items, title: { runs: [{ text: title }] }, ...extra } } },
});
const feed = {
  contents: {
    richGridRenderer: {
      contents: [
        video('keep1'),
        { richItemRenderer: { content: { adSlotRenderer: { id: 'ad' } } } },
        { richItemRenderer: { content: { backstagePostThreadRenderer: { post: 'gone-post' } } } },
        shelf('Watch it again', [video('gone-history')]),
        shelf('Recently watched', [video('gone-history2')], { endpoint: { browseEndpoint: { browseId: 'FEhistory' } } }),
        shelf('YouTube Playables', [{ richItemRenderer: { content: { miniGameCardViewModel: { id: 'game' } } } }]),
        { richItemRenderer: { content: { lockupViewModel: { contentId: 'RDMMgone-mix' } } } },
        { richItemRenderer: { content: { radioRenderer: { playlistId: 'RDgone-radio' } } } },
        { richItemRenderer: { content: { lockupViewModel: { contentId: 'PLkeep-playlist' } } } },
        shelf('Breaking news', [video('keep2')]),
      ],
    },
  },
  playerResponse: { adPlacements: [1], playerAds: [2], videoDetails: { videoId: 'keep3' } },
};
const parsed = page.JSON.parse(JSON.stringify(feed));
const text = JSON.stringify(parsed);
assert.deepEqual(text.match(/keep[-\w]*|gone[-\w]*|"ad"|"game"/g), ['keep1', 'keep-playlist', 'keep2', 'keep3']);
assert.ok(!/adPlacements|playerAds/.test(text), 'player ad fields are removed');
assert.ok(text.includes('Breaking news'), 'an ordinary shelf stays');

assert.equal(isAllowedYouTubeUrl('https://m.youtube.com/watch?v=abc123'), true);
assert.equal(isAllowedYouTubeUrl('https://accounts.google.com/signin'), true);
assert.equal(isAllowedYouTubeUrl('intent://m.youtube.com/watch?v=abc123'), false);
assert.equal(isAllowedYouTubeUrl('http://m.youtube.com/'), false);
assert.equal(isAllowedYouTubeUrl('https://evil.example/youtube.com'), false);
assert.equal(shortsWatchUrl('https://m.youtube.com/shorts/jNQXAC9IVRw'), 'https://m.youtube.com/watch?v=jNQXAC9IVRw');
assert.equal(shortsWatchUrl('https://m.youtube.com/watch?v=jNQXAC9IVRw'), undefined);

console.log('YouTube module checks passed.');
