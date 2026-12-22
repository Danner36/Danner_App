// Pure checks for the YouTube module: the page script parses, installs on youtube.com hosts
// only, and prunes ads, posts, Playables, Mixes, and the watch-history shelf from parsed data while
// keeping ordinary videos; a video watched before resumes; and the navigation rules.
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
function pageOn(hostname, overrides = {}) {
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
    ...overrides,
  };
  window.window = window;
  Object.assign(document, overrides.documentParts);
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

// One watch page with a fake player. The clock runs at the pace of the page's own 250 ms timer.
const LENGTH = 3767;
function storage(values = {}) {
  const items = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    read: (key) => JSON.parse(items.get(key) ?? '{}'),
  };
}
function watch({ address = '/watch?v=VID', bars, own, seekWorks = true, startSeconds, video: state = {} } = {}) {
  let now = 1_000_000;
  const timers = [];
  const seeks = [];
  const loads = [];
  const video = { currentTime: 0, duration: LENGTH, ended: false, paused: false, readyState: 4, ...state };
  const player = {
    ...element(),
    getPlayerResponse: () => ({
      playerConfig: startSeconds ? { playbackStartConfig: { startSeconds } } : undefined,
      videoDetails: { lengthSeconds: String(LENGTH), videoId: 'VID' },
    }),
    loadVideoById: (id, start) => loads.push([id, start]),
    querySelector: () => video,
    seekTo: (seconds) => {
      seeks.push(seconds);
      if (seekWorks) {
        video.currentTime = seconds;
      }
    },
  };
  const local = storage(own ? { 'danner-resume': { VID: own } } : {});
  const url = new URL(address, 'https://m.youtube.com');
  class FakeDate extends Date {
    static now() {
      return now;
    }
  }
  const page = pageOn('m.youtube.com', {
    Date: FakeDate,
    documentParts: { getElementById: (id) => (id === 'movie_player' ? player : null) },
    localStorage: local,
    location: { hostname: url.hostname, href: url.href, pathname: url.pathname, search: url.search },
    sessionStorage: storage(bars ? { 'danner-bars': { VID: bars } } : {}),
    setInterval: (callback, ms) => timers.push({ callback, ms }),
  });
  const run = (seconds) => {
    for (let tick = 0; tick < seconds * 4; tick += 1) {
      now += 250;
      if (!video.paused && video.readyState > 2) {
        video.currentTime += 0.25;
      }
      timers.filter(({ ms }) => ms === 250).forEach(({ callback }) => callback());
    }
  };
  const go = (next) => {
    page.location.href = new URL(next, url).href;
    page.location.pathname = new URL(next, url).pathname;
  };
  return { leave: () => go('/'), loads, local, open: () => go(address), run, seeks, video };
}

{
  // Opened again after a while on another page, a video still loading is not taken for a stuck one.
  const page = watch({ video: { paused: false, readyState: 0 } });
  page.run(1);
  page.leave();
  page.run(10);
  page.open();
  page.video.currentTime = 0;
  page.run(1);
  assert.deepEqual(page.loads, [], 'the player is not loaded again');
}

const resumed = (options) => {
  const page = watch(options);
  page.run(5);
  return page.seeks;
};
assert.deepEqual(resumed({}), [], 'a new video starts at 0:00');
assert.deepEqual(resumed({ own: { at: 1, position: 900 } }), [900], 'the saved position is used once');
assert.deepEqual(resumed({ bars: { at: 1, percent: 50 } }), [LENGTH / 2], 'a red bar alone is enough');
assert.deepEqual(
  resumed({ bars: { at: 2, percent: 24 }, own: { at: 1, position: 910 } }),
  [910],
  'the exact position wins over a bar that agrees with it',
);
assert.deepEqual(
  resumed({ bars: { at: 2, percent: 50 }, own: { at: 1, position: 300 } }),
  [LENGTH / 2],
  'a newer bar from another device wins',
);
assert.deepEqual(
  resumed({ bars: { at: 1, percent: 10 }, own: { at: 2, position: 900 } }),
  [900],
  'a position saved after the bar was read wins',
);
assert.deepEqual(resumed({ address: '/watch?v=VID&t=1h2s', own: { at: 1, position: 900 } }), [], 'a start time in the address stands');
assert.deepEqual(resumed({ own: { at: 1, position: 900 }, startSeconds: 400 }), [], "YouTube's own start stands");
assert.deepEqual(resumed({ own: { at: 1, position: 900 }, startSeconds: 6 }), [900], 'a feed preview is not a start');
assert.deepEqual(resumed({ own: { at: 1, position: LENGTH - 20 } }), [], 'a finished video starts over');
assert.deepEqual(resumed({ bars: { at: 1, percent: 100 } }), [], 'a full bar starts over');
assert.deepEqual(resumed({ own: { at: 1, position: 900 }, video: { duration: 15 } }), [], 'an ad is not moved');
assert.equal(resumed({ own: { at: 1, position: 900 }, seekWorks: false }).length, 3, 'a seek that never works stops');

const watched = watch();
watched.run(30);
const { position } = watched.local.read('danner-resume').VID;
assert.ok(position >= 24 && position <= 30, `the position is saved while the video plays (${position})`);
const restarted = watch({ own: { at: 1, position: 900 } });
restarted.run(2);
restarted.video.currentTime = 0;
restarted.run(5);
assert.deepEqual(restarted.seeks, [900], 'a person who goes back to the start stays there');

assert.equal(isAllowedYouTubeUrl('https://m.youtube.com/watch?v=abc123'), true);
assert.equal(isAllowedYouTubeUrl('https://accounts.google.com/signin'), true);
assert.equal(isAllowedYouTubeUrl('intent://m.youtube.com/watch?v=abc123'), false);
assert.equal(isAllowedYouTubeUrl('http://m.youtube.com/'), false);
assert.equal(isAllowedYouTubeUrl('https://evil.example/youtube.com'), false);
assert.equal(shortsWatchUrl('https://m.youtube.com/shorts/jNQXAC9IVRw'), 'https://m.youtube.com/watch?v=jNQXAC9IVRw');
assert.equal(shortsWatchUrl('https://m.youtube.com/watch?v=jNQXAC9IVRw'), undefined);

console.log('YouTube module checks passed.');
