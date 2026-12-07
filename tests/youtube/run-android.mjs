// Drives the YouTube module on an Android emulator and checks that ads and Shorts never
// reach the page. Needs a release build made with EXPO_PUBLIC_WEBVIEW_DEBUG=1, so Chrome
// DevTools can attach to the module's WebView. It clears the app's data.
//
//   node tests/youtube/run-android.mjs --apk <apk> [--record <out.mp4>] [--keep]
//
// Each check reads the page through DevTools: the raw responses YouTube sent (so the ads it
// served are counted), what the page and player received, and what is on screen.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PACKAGE = 'com.example.location_helper';
const PORT = 9333;
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const apk = argument('--apk');
const record = argument('--record');
// Turns the shield off through DevTools, to count what YouTube serves without it.
const baseline = process.argv.includes('--baseline');
const dumpPath = path.join(mkdtempSync(path.join(tmpdir(), 'youtube-')), 'window.xml');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

function adb(...args) {
  return execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function unescapeXml(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Whether the app's window holds the keep-screen-on flag.
function keepsScreenOn() {
  const windows = adb('shell', 'dumpsys', 'window', 'windows');
  const blocks = windows.split(/\n(?=\s*Window #)/).filter((block) => block.includes(`${PACKAGE}/`));
  return blocks.some((block) => /\bfl=[^\n]*KEEP_SCREEN_ON/.test(block));
}

async function dump() {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      adb('shell', 'uiautomator', 'dump', '/sdcard/youtube.xml');
      adb('pull', '/sdcard/youtube.xml', dumpPath);
      const nodes = [];
      for (const match of readFileSync(dumpPath, 'utf8').matchAll(/<node\b([^>]*?)\/?>/g)) {
        const attribute = (name) => {
          const found = new RegExp(`\\b${name}="([^"]*)"`).exec(match[1]);
          return found ? unescapeXml(found[1]) : '';
        };
        const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attribute('bounds'));
        nodes.push({
          bounds: bounds ? bounds.slice(1).map(Number) : [0, 0, 0, 0],
          description: attribute('content-desc'),
          text: attribute('text'),
        });
      }
      return nodes;
    } catch {
      await delay(700);
    }
  }
  throw new Error('The screen could not be read.');
}

async function tapLabel(label, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const node = (await dump()).find((entry) => entry.text === label || entry.description === label);
    if (node) {
      const [left, top, right, bottom] = node.bounds;
      adb('shell', 'input', 'tap', String((left + right) >> 1), String((top + bottom) >> 1));
      return;
    }
    await delay(500);
  }
  throw new Error(`Timed out waiting for "${label}".`);
}

class Page {
  static async attach() {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const sockets = adb('shell', 'cat', '/proc/net/unix')
        .split('\n')
        .map((line) => /@(webview_devtools_remote_\d+)/.exec(line)?.[1])
        .filter(Boolean);
      for (const socket of new Set(sockets)) {
        adb('forward', `tcp:${PORT}`, `localabstract:${socket}`);
        try {
          const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
          const target = targets.find((entry) => entry.type === 'page' && /youtube\.com/.test(entry.url));
          if (target) {
            const page = new Page(target.webSocketDebuggerUrl);
            await page.opened;
            return page;
          }
        } catch {}
      }
      await delay(1000);
    }
    throw new Error('The YouTube WebView did not offer DevTools; build with EXPO_PUBLIC_WEBVIEW_DEBUG=1.');
  }

  constructor(url) {
    this.next = 1;
    this.pending = new Map();
    this.listeners = [];
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { reject, resolve } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) {
          reject(new Error(message.error.message));
        } else {
          resolve(message.result);
        }
      } else if (message.method) {
        for (const listener of this.listeners) {
          listener(message);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.next++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} got no answer; the YouTube page is gone.`));
      }, 20_000);
      this.pending.set(id, {
        reject: (error) => (clearTimeout(timer), reject(error)),
        resolve: (value) => (clearTimeout(timer), resolve(value)),
      });
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      awaitPromise: true,
      expression,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
    }
    return result.result.value;
  }

  async waitFor(expression, description, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate(expression);
        if (value) {
          return value;
        }
      } catch {}
      await delay(500);
    }
    throw new Error(`Timed out waiting for ${description}.`);
  }
}

// Counts the ad fields YouTube itself sent, read from the raw network bodies.
function watchServedAds(page) {
  const served = { bodies: 0, placements: 0, slots: 0, urls: [] };
  const wanted = new Map();
  page.listeners.push(async (message) => {
    if (message.method === 'Network.responseReceived') {
      const url = message.params.response.url;
      if (/\/youtubei\/v1\/(player|next|browse|search|reel)|youtube\.com\/(watch\?|results\?|$)/.test(url)) {
        wanted.set(message.params.requestId, url);
      }
    } else if (message.method === 'Network.loadingFinished' && wanted.has(message.params.requestId)) {
      const url = wanted.get(message.params.requestId);
      wanted.delete(message.params.requestId);
      try {
        const { base64Encoded, body } = await page.send('Network.getResponseBody', {
          requestId: message.params.requestId,
        });
        const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
        const placements = (text.match(/"adPlacements"|"adSlotRenderer"|"promotedSparklesWebRenderer"/g) ?? []).length;
        const slots = (text.match(/"adSlots"|"playerAds"/g) ?? []).length;
        served.bodies += 1;
        served.placements += placements;
        served.slots += slots;
        if (placements + slots > 0) {
          served.urls.push(new URL(url).pathname);
        }
      } catch {}
    }
  });
  return served;
}

const VISIBLE_ADS = `(() => {
  const selectors = ['ad-slot-renderer', 'ytm-ad-slot-renderer', 'ytm-companion-ad-renderer',
    'ytm-promoted-sparkles-web-renderer', 'ytm-promoted-video-renderer', 'ytm-display-ad-renderer',
    '.ytp-ad-module *', 'ytm-reel-shelf-renderer', 'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2', 'ytm-backstage-post-thread-renderer', 'ytm-backstage-post-renderer',
    'mini-game-card-view-model', 'ytm-pivot-bar-item-renderer'];
  const shown = [];
  for (const selector of selectors) {
    for (const node of document.querySelectorAll(selector)) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        const shorts = selector === 'ytm-pivot-bar-item-renderer' && /shorts/i.test(node.textContent);
        if (selector !== 'ytm-pivot-bar-item-renderer' || shorts) {
          shown.push(selector);
        }
      }
    }
  }
  return shown;
})()`;

const PLAYER_STATE = `(() => {
  const player = document.querySelector('.html5-video-player');
  const video = player && player.querySelector('video');
  const response = player && player.getPlayerResponse ? player.getPlayerResponse() : window.ytInitialPlayerResponse;
  return {
    ad: !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')),
    adFields: response ? ['adPlacements', 'adSlots', 'playerAds'].filter((key) => key in response) : [],
    path: location.pathname + location.search,
    playing: !!video && !video.paused && video.currentTime > 0,
    time: video ? video.currentTime : 0,
    title: response?.videoDetails?.title ?? '',
  };
})()`;

async function main() {
  if (apk) {
    log('Installing the build.');
    try {
      adb('uninstall', PACKAGE);
    } catch {}
    adb('install', apk);
  } else {
    adb('shell', 'pm', 'clear', PACKAGE);
  }
  adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', '1800000');
  adb('shell', 'svc', 'power', 'stayon', 'true');

  let recorder;
  if (record) {
    recorder = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '6000000', '--time-limit', '180', '/sdcard/youtube.mp4']);
    await delay(1500);
  }

  adb('shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1');
  log('Adding YouTube from + under Custom modules.');
  await tapLabel('Add team', 60_000);
  await tapLabel('Custom modules');
  await tapLabel('YouTube');
  await delay(1200);
  const onHub = (await dump()).some((node) => node.description === 'YouTube' || node.text === 'YouTube');
  if (!onHub || (await dump()).some((node) => node.text === 'Custom modules')) {
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await delay(800);
  }
  await tapLabel('YouTube');

  const page = await Page.attach();
  await page.send('Network.enable', { maxResourceBufferSize: 20_000_000, maxTotalBufferSize: 100_000_000 });
  await page.send('Runtime.enable');
  if (baseline) {
    await page.waitFor(`document.readyState !== 'loading'`, 'the first page');
    await page.evaluate(`sessionStorage.setItem('danner-shield-off', '1')`);
    log('Baseline: shield off.');
  }
  const served = watchServedAds(page);
  const failures = [];
  const check = (condition, text) => {
    log(`${condition ? 'PASS' : 'FAIL'} ${text}`);
    if (!condition) {
      failures.push(text);
    }
  };

  // Swipes down from y `from` to `to` (screen pixels) and reports whether the page loaded again.
  const pulled = async (from, to) => {
    await page.evaluate(`window.__dannerPullMark = 1`);
    adb('shell', 'input', 'swipe', '540', from, '540', to, '600');
    try {
      await page.waitFor(`!window.__dannerPullMark && !!window.__DANNER_YT_SHIELD__ && document.readyState === 'complete'`, 'the page to load again', 12_000);
      return true;
    } catch {
      return false;
    }
  };

  // The first page is a blank placeholder until the page script is registered.
  await page.waitFor(`location.hostname.endsWith('youtube.com') && document.readyState === 'complete'`, 'the home page');
  if (baseline) {
    await page.evaluate(`location.reload()`);
    await delay(3000);
    await page.waitFor(`document.readyState === 'complete'`, 'the home page');
  }
  const shieldOn = await page.evaluate(`!!window.__DANNER_YT_SHIELD__ && !window.__DANNER_YT_SHIELD__.off`);
  check(shieldOn !== baseline, baseline ? 'shield is off for the baseline' : 'shield runs on m.youtube.com');
  if (shieldOn === baseline) {
    log(`first page: ${JSON.stringify(await page.evaluate(`({ href: location.href, shield: window.__DANNER_YT_SHIELD__ || null, ready: document.readyState })`))}`);
  }
  await delay(4000);

  log('Search results (where YouTube places promoted videos).');
  await page.evaluate(`location.href = '/results?search_query=nfl+highlights'`);
  await page.waitFor(`document.querySelectorAll('ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-media-item').length > 3`, 'search results');
  for (let i = 0; i < 6; i += 1) {
    adb('shell', 'input', 'swipe', '540', '1700', '540', '700', '350');
    await delay(1200);
  }
  const searchAds = await page.evaluate(VISIBLE_ADS);
  check(searchAds.length === 0, `no ad or Shorts element visible in search results (${searchAds.join(', ') || 'none'})`);
  for (let i = 0; i < 6; i += 1) {
    adb('shell', 'input', 'swipe', '540', '700', '540', '1700', '250');
    await delay(400);
  }

  log('Open a result in the page (in-page navigation, player data through fetch).');
  const before = served.placements + served.slots;
  const opened = await page.evaluate(`(() => {
    const link = [...document.querySelectorAll('a[href^="/watch?v="]')].find((node) => node.getBoundingClientRect().height > 0);
    if (!link) { return ''; }
    link.click();
    return link.getAttribute('href');
  })()`);
  check(!!opened, `a search result opens (${opened || 'none'})`);
  if (opened) {
    await page.waitFor(`location.pathname === '/watch' && !!document.querySelector('.html5-video-player video')`, 'the in-page watch page', 40_000);
    // Up to 40 s: a stalled stream is reloaded twice, then the page once.
    let state;
    for (let second = 0; second < 40; second += 1) {
      state = await page.evaluate(PLAYER_STATE).catch(() => ({ adFields: [], playing: false, time: 0 }));
      if (state.playing && state.time > 2) {
        break;
      }
      if (second === 6) {
        await page.evaluate(`document.querySelector('.html5-video-player video')?.play().catch(() => {}), true`);
      }
      await delay(1000);
    }
    const servedHere = served.placements + served.slots - before;
    log(`YouTube served ${servedHere} ad fields for this in-page watch.`);
    check(baseline ? true : state.adFields.length === 0, `in-page watch: player holds no ad fields (${state.adFields.join(', ') || 'none'})`);
    check(state.playing || state.time > 0, `in-page watch: the video plays (${state.time.toFixed(1)} s)`);
    if (!(state.playing || state.time > 0)) {
      const shot = path.join(tmpdir(), 'youtube-not-playing.png');
      execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }).length &&
        (await import('node:fs')).writeFileSync(shot, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }));
      const overlay = await page.evaluate(`(() => {
        const v = document.querySelector('.html5-video-player video');
        const p = document.querySelector('.html5-video-player');
        const dialogs = [...document.querySelectorAll('[role="dialog"], dialog, ytm-bottom-sheet-renderer, .YtWebScrimDialogContainer, tp-yt-paper-dialog, ytm-popup-container > *')]
          .filter((n) => n.getBoundingClientRect().height > 0).map((n) => n.tagName.toLowerCase() + ': ' + (n.textContent || '').trim().slice(0, 80));
        return { shield: window.__DANNER_YT_SHIELD__, dialogs, playerClass: p && p.className, readyState: v && v.readyState, paused: v && v.paused, error: v && v.error && v.error.code, src: !!(v && (v.src || v.currentSrc)) };
      })()`);
      log(`not playing: ${JSON.stringify(overlay)}; screenshot ${shot}`);
    }
    const beforeBack = await page.evaluate(`JSON.stringify({ fullscreen: !!document.fullscreenElement, canGoBack: !!(window.navigation && window.navigation.canGoBack), path: location.pathname })`);
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await delay(3000);
    const back = await page.evaluate(`location.pathname`);
    if (back !== '/results') {
      log(`before Back: ${beforeBack}`);
    }
    check(back === '/results', `Back returns to the results page (${back})`);
  }

  log('A Shorts link tapped inside the page.');
  const shortsLink = await page.evaluate(`(() => {
    const link = document.querySelector('a[href^="/shorts/"]');
    if (!link) { return ''; }
    const href = link.getAttribute('href');
    link.click();
    return href;
  })()`);
  if (shortsLink) {
    await delay(5000);
    const landed = await page.evaluate(`location.pathname + location.search`);
    const id = /\/shorts\/([^/?]+)/.exec(shortsLink)[1];
    check(landed === `/watch?v=${id}` || landed.startsWith(`/watch?v=${id}&`), `Shorts link opens the watch page (${landed})`);
  } else {
    log('No Shorts link on the page to tap.');
  }

  const videos = ['jNQXAC9IVRw', 'dQw4w9WgXcQ', 'kJQP7kiw5Fk', '9bZkp7q19f0'];
  for (const id of videos) {
    log(`Watch page ${id}.`);
    await page.evaluate(`location.href = '/watch?v=${id}'`);
    await page.waitFor(`!!document.querySelector('.html5-video-player video')`, 'the player', 40_000);
    await page.evaluate(`(() => { const v = document.querySelector('.html5-video-player video'); if (v && v.paused) { v.play().catch(() => {}); } return true; })()`);
    let sawAd = false;
    let state;
    for (let second = 0; second < 25; second += 1) {
      state = await page.evaluate(PLAYER_STATE);
      sawAd ||= state.ad;
      if (state.playing && state.time > 8) {
        break;
      }
      if (second === 3 && !state.playing) {
        const box = await page.evaluate(`(() => { const r = document.querySelector('.html5-video-player').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, devicePixelRatio]; })()`);
        adb('shell', 'input', 'tap', String(Math.round(box[0] * box[2])), String(Math.round((box[1] + 0) * box[2]) + 240));
      }
      await delay(1000);
    }
    const early = await page.evaluate(`window.__DANNER_YT_SHIELD__ && window.__DANNER_YT_SHIELD__.early`);
    check(baseline || early === true, `${id}: shield started before the page's first script`);
    check(state.adFields.length === 0, `${id}: player response holds no ad fields (${state.adFields.join(', ') || 'none'})`);
    check(!sawAd, `${id}: no ad played before or during the first seconds`);
    check(state.playing, `${id}: the video itself plays (${state.time.toFixed(1)} s)`);
    if (!baseline) {
      check(keepsScreenOn(), `${id}: the screen is kept awake while the video plays`);
    }
    const watchAds = await page.evaluate(VISIBLE_ADS);
    check(watchAds.length === 0, `${id}: no ad or Shorts element visible on the watch page (${watchAds.join(', ') || 'none'})`);
  }
  if (!baseline) {
    check(!(await pulled('1300', '2100')), 'pulling down on a watch page does not load it again');
  }

  log('A Shorts address opens the normal watch page.');
  await page.evaluate(`location.href = '/shorts/jNQXAC9IVRw'`);
  await delay(5000);
  const shortsPath = await page.evaluate(`location.pathname + location.search`);
  check(/^\/watch\?v=jNQXAC9IVRw(&|$)/.test(shortsPath), `Shorts redirected (${shortsPath})`);

  log('Home feed.');
  await page.evaluate(`location.href = '/'`);
  await page.waitFor(`document.readyState === 'complete'`, 'home');
  await delay(4000);
  if (!baseline) {
    await page.evaluate(`window.scrollTo(0, 0)`);
    check(await pulled('700', '1700'), 'pulling down at the top of home loads it again');
    await delay(4000);
  }
  for (let i = 0; i < 4; i += 1) {
    adb('shell', 'input', 'swipe', '540', '1700', '540', '700', '350');
    await delay(1200);
  }
  if (!baseline) {
    check(!(await pulled('900', '1300')), 'pulling down part way up home scrolls without loading it again');
  }
  const homeAds = await page.evaluate(VISIBLE_ADS);
  if (!baseline) {
    const idle = await page.evaluate(`![...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended)`);
    if (idle) {
      await delay(1500);
      // The page reports no playing video, which releases the app's keep-awake and clears the
      // keep-screen-on the WebView's own media wake lock can leave behind.
      const shield = await page.evaluate(`window.__DANNER_YT_SHIELD__`);
      check(shield && shield.playing === false, 'the page reports no playing video on home');
      check(!keepsScreenOn(), 'the screen may sleep again once no video plays');
    }
  }
  check(homeAds.length === 0, `no ad or Shorts element visible on home (${homeAds.join(', ') || 'none'})`);

  const bar = await page.evaluate(`(() => {
    const node = document.querySelector('ytm-pivot-bar-renderer');
    if (!node) { return null; }
    const box = node.getBoundingClientRect();
    return { gap: Math.round(innerHeight - box.bottom), padding: getComputedStyle(node).paddingBottom };
  })()`);
  check(!!bar && bar.gap === 0 && (baseline || bar.padding === '0px'), `bottom bar sits on the screen edge with no inset padding (${JSON.stringify(bar)})`);

  log('A channel Posts tab.');
  await page.evaluate(`location.href = '/@MrBeast/posts'`);
  await delay(2000);
  await page.waitFor(`document.readyState === 'complete'`, 'the channel page');
  await delay(5000);
  const postServed = await page.evaluate(`document.documentElement.innerHTML.length`);
  const posts = await page.evaluate(VISIBLE_ADS);
  check(posts.length === 0, `no post visible on a channel's Posts tab (${posts.join(', ') || 'none'}; page ${postServed} chars)`);

  const stats = await page.evaluate(`window.__DANNER_YT_SHIELD__`);
  log(`YouTube served ${served.placements + served.slots} ad fields in ${served.bodies} responses (${[...new Set(served.urls)].join(', ') || 'none'}).`);
  log(`Shield: ${JSON.stringify(stats)}`);

  page.socket.close();
  log('Back on the first YouTube page returns to the hub.');
  await tapLabel('Return to Danner Apps');
  await delay(1500);
  await tapLabel('YouTube');
  const fresh = await Page.attach();
  await fresh.waitFor(`location.hostname.endsWith('youtube.com') && document.readyState === 'complete'`, 'YouTube home');
  await delay(2500);
  fresh.socket.close();
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await delay(2000);
  const afterBack = await dump();
  check(afterBack.some((node) => node.description === 'Add team'), 'Back on YouTube home returns to the hub');

  log('Apps returns to the hub, and the tile survives a relaunch.');
  if (!afterBack.some((node) => node.description === 'Add team')) {
    await tapLabel('Return to Danner Apps');
    await delay(1500);
  }
  check((await dump()).some((node) => node.description === 'YouTube' || node.text === 'YouTube'), 'hub shows the YouTube tile');
  if (!baseline) {
    check(!keepsScreenOn(), 'the screen may sleep on the hub after watching');
  }
  adb('shell', 'am', 'force-stop', PACKAGE);
  adb('shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1');
  await delay(5000);
  check((await dump()).some((node) => node.description === 'YouTube' || node.text === 'YouTube'), 'the YouTube tile is still on the hub after a relaunch');

  if (recorder) {
    adb('shell', 'pkill', '-INT', 'screenrecord');
    await delay(3000);
    adb('pull', '/sdcard/youtube.mp4', record);
    log(`Recording saved.`);
  }
  assert.equal(failures.length, 0, `Failed: ${failures.join('; ')}`);
  log('All YouTube checks passed.');
}

let finished = false;
process.on('beforeExit', () => {
  if (!finished) {
    console.error('The run stopped before its last check.');
    process.exit(1);
  }
});
main().then(() => {
  finished = true;
}, (error) => {
  finished = true;
  console.error(error.message);
  process.exit(1);
});
