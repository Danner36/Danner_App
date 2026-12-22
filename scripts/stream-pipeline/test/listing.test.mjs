import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import {
  EXTRACT_USER_AGENT,
  browserChannel,
  browserMajorVersion,
  chromeUserAgent,
  isUnscannedBody,
  newExtractContext,
  browserEnvironment,
  createPlayerCapture,
  isMaskableHost,
  launchExtractBrowser,
  describeUrlForLog,
  extractFromListing,
  extractRunsHeaded,
  httpsProviderUrl,
  isCloudflareChallengeTitle,
  isIgnoredPlayerFrame,
  opponentSlugVariants,
  selectListingLink,
  videoPlayMethod,
} from '../lib/extract/listing.mjs';
import { redactHosts } from '../lib/redact.mjs';

const extractSourcePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../lib/extract/listing.mjs',
);

test('skips Cloudflare Turnstile and YouTube chat frames', () => {
  assert.equal(
    isIgnoredPlayerFrame(
      'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/av0/rch/ryc3a/0x4AAAAAAADnPIDROrmt1Wwj/light/fbE/new/normal?lang=auto',
    ),
    true,
  );
  assert.equal(
    isIgnoredPlayerFrame(
      'https://www.youtube.com/live_chat?v=1-K8pOUDDO4&embed_domain=example.invalid',
    ),
    true,
  );
  assert.equal(
    isIgnoredPlayerFrame('https://gooz.aapmains.net/new-stream-embed/56072?ad=111'),
    false,
  );
  assert.equal(
    isIgnoredPlayerFrame(
      'https://example.invalid/nfl/seattle-seahawks-new-england-patriots/43533696',
    ),
    false,
  );
});

test('only dotted, non-provider hosts can become masks', () => {
  assert.equal(isMaskableHost('listing-one.test'), true);
  assert.equal(isMaskableHost('www.listing-one.test'), true);
  assert.equal(isMaskableHost('the'), false);
  assert.equal(isMaskableHost('www.the'), false);
  assert.equal(isMaskableHost('gooz.aapmains.net'), false);
  assert.equal(isMaskableHost('a.gooz.aapmains.net'), false);
  assert.equal(isMaskableHost(undefined), false);
});

test('the browser environment holds what Chromium needs and no token or key', () => {
  const env = browserEnvironment({
    DISPLAY: ':99',
    GITHUB_TOKEN: 'token-value',
    HOME: '/home/runner',
    PATH: '/usr/bin',
    RUN_PROGRESS_KEY: 'key-value',
    RUN_STATUS_KEY: 'key-value',
    STREAM_PIPELINE_CONFIG: 'secret-value',
    STREAM_PIPELINE_CONFIG_PATH: '/tmp/config',
    WORKER_URL: 'https://worker.test',
    XAUTHORITY: '/tmp/xauth',
  });
  assert.deepEqual(env, { DISPLAY: ':99', HOME: '/home/runner', PATH: '/usr/bin', XAUTHORITY: '/tmp/xauth' });
});

test('Windows-spelled environment names still reach the browser', () => {
  assert.deepEqual(browserEnvironment({ Path: 'C:\\bin', SystemRoot: 'C:\\Windows' }), {
    PATH: 'C:\\bin',
    SYSTEMROOT: 'C:\\Windows',
  });
});

test('the browser is launched with that environment and the sandbox setting left alone', async () => {
  let options;
  const browser = {};
  const launched = await launchExtractBrowser({
    chromium: {
      launch: async (received) => {
        options = received;
        return browser;
      },
    },
    env: { GITHUB_TOKEN: 'token-value', PATH: '/usr/bin', RUN_PROGRESS_KEY: 'key-value' },
  });
  assert.equal(launched, browser);
  assert.deepEqual(options.env, { PATH: '/usr/bin' });
  assert.equal('chromiumSandbox' in options, false);
});

test('video.play() only counts when a video element exists', () => {
  assert.equal(videoPlayMethod(0), undefined);
  assert.equal(videoPlayMethod(2), 'video.play()');
});

test('extractor uses a desktop Chrome user agent', () => {
  assert.match(EXTRACT_USER_AGENT, /Windows NT 10\.0/);
  assert.match(EXTRACT_USER_AGENT, /Chrome\/\d+/);
  assert.equal(EXTRACT_USER_AGENT.includes('HeadlessChrome'), false);
  assert.equal(EXTRACT_USER_AGENT.includes('DannerGuardians'), false);
});

test('the listing module loads no schedule', async () => {
  const source = await readFile(extractSourcePath, 'utf8');
  assert.equal(source.includes('schedule/'), false);
});

test('detects Cloudflare challenge page titles', () => {
  assert.equal(isCloudflareChallengeTitle('Just a moment...'), true);
  assert.equal(
    isCloudflareChallengeTitle('Seattle Seahawks vs New England Patriots'),
    false,
  );
});

test('extractRunsHeaded follows EXTRACT_HEADED and GITHUB_ACTIONS', () => {
  const saved = {
    EXTRACT_HEADED: process.env.EXTRACT_HEADED,
    EXTRACT_HEADLESS: process.env.EXTRACT_HEADLESS,
    GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
  };
  try {
    process.env.EXTRACT_HEADED = '';
    process.env.EXTRACT_HEADLESS = '';
    process.env.GITHUB_ACTIONS = '';
    assert.equal(extractRunsHeaded(), false);

    process.env.GITHUB_ACTIONS = 'true';
    assert.equal(extractRunsHeaded(), true);

    process.env.EXTRACT_HEADLESS = '1';
    assert.equal(extractRunsHeaded(), false);

    process.env.GITHUB_ACTIONS = '';
    process.env.EXTRACT_HEADLESS = '';
    process.env.EXTRACT_HEADED = '1';
    assert.equal(extractRunsHeaded(), true);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});

test('extractor opens the inner page by clicking the listing link', async () => {
  const source = await readFile(extractSourcePath, 'utf8');
  assert.match(source, /openInnerPageFromLink/);
  assert.match(source, /waitForPlayerEmbeds/);
  assert.equal(source.includes('await basePage.close();'), false);
});

const LISTING = 'https://listing.example.test';

function link(pathname, text = '') {
  const score = /\/(mlb|nfl|stream)\//.test(pathname) ? 13 : 10;
  return { href: `${LISTING}${pathname}`, hrefNeedleMatched: true, score, text };
}

test('opponent slug variants cover full names, nicknames, and school names', () => {
  assert.deepEqual(opponentSlugVariants('Detroit Tigers'), ['detroit-tigers', 'tigers']);
  assert.equal(opponentSlugVariants('St. Louis Cardinals')[0], 'st-louis-cardinals');
  assert.ok(opponentSlugVariants('Kansas State Wildcats').includes('kansas-state'));
  assert.ok(opponentSlugVariants('Texas A&M Aggies').includes('texas-am-aggies'));
  assert.deepEqual(opponentSlugVariants('Athletics'), ['athletics']);
  assert.deepEqual(opponentSlugVariants(''), []);
});

test('link selection uses the opponent to separate same-day Cyclones sports', () => {
  const links = [
    link('/ncaaf/iowa-hawkeyes-iowa-state-cyclones/1'),
    link('/ncaab/kansas-jayhawks-iowa-state-cyclones/2'),
  ];
  const basketball = selectListingLink(links, {
    hrefNeedles: ['iowa-state-cyclones'],
    opponentName: 'Kansas Jayhawks',
  });
  assert.equal(basketball.link?.href, `${LISTING}/ncaab/kansas-jayhawks-iowa-state-cyclones/2`);
  const football = selectListingLink(links, {
    hrefNeedles: ['iowa-state-cyclones'],
    opponentName: 'Iowa Hawkeyes',
  });
  assert.equal(football.link?.href, `${LISTING}/ncaaf/iowa-hawkeyes-iowa-state-cyclones/1`);
});

test('the team needle cannot satisfy the opponent check', () => {
  const selection = selectListingLink([link('/ncaab/iowa-state-cyclones/2')], {
    hrefNeedles: ['iowa-state-cyclones'],
    opponentName: 'Iowa State Cyclones',
    requireOpponent: true,
  });
  assert.equal(selection.failure, 'opponent_not_found');
});

test('a lone link that names nobody is accepted unless requireOpponent is true', () => {
  const links = [link('/mlb/cleveland-guardians-live/1')];
  const options = {
    hrefNeedles: ['cleveland-guardians'],
    opponentName: 'Detroit Tigers',
    otherTeamSlugs: ['boston-red-sox'],
  };
  assert.equal(selectListingLink(links, options).link?.href, `${LISTING}/mlb/cleveland-guardians-live/1`);
  assert.equal(
    selectListingLink(links, { ...options, requireOpponent: true }).failure,
    'opponent_not_found',
  );
});

test('a lone link that spells out another team is refused, whatever requireOpponent says', () => {
  for (const requireOpponent of [true, false, undefined]) {
    const selection = selectListingLink([link('/mlb/boston-red-sox-cleveland-guardians/1')], {
      hrefNeedles: ['cleveland-guardians'],
      opponentName: 'Detroit Tigers',
      otherTeamSlugs: ['boston-red-sox'],
      requireOpponent,
    });
    assert.equal(selection.failure, 'opponent_not_found');
  }
});

// The folders and slugs below are the ones past runs logged for one real listing.
const SCHOOL_FOLDERS = {
  football: ['/cfb/', '/ncaaf/'],
  'mens-basketball': ['/ncaa-men/', '/ncaab/'],
  'womens-basketball': ['/ncaa-women/', '/ncaab/'],
};

function schoolOptions(sport, slug, opponentName, extra = {}) {
  const own = SCHOOL_FOLDERS[sport];
  return {
    hrefNeedles: [slug],
    leagueHints: own,
    opponentName,
    otherSportHints: Object.values(SCHOOL_FOLDERS).flat().filter((hint) => !own.includes(hint)),
    otherTeamSlugs: ['byu-cougars', 'michigan-wolverines', 'north-carolina-central-eagles'],
    requireOpponent: true,
    ...extra,
  };
}

test('a lone link for the school\'s football game is never taken for a basketball game', () => {
  const selection = selectListingLink(
    [link('/cfb/ohio-state-buckeyes-michigan-wolverines/1')],
    schoolOptions('womens-basketball', 'ohio-state-buckeyes', 'VCU Rams'),
  );
  assert.equal(selection.failure, 'link_not_found');
  assert.equal(selection.otherSport.length, 1);
});

test('a lone men\'s link is never taken for the women\'s game, not even against the same school', () => {
  for (const [pathname, opponent] of [
    ['/ncaa-men/north-carolina-central-eagles-iowa-state-cyclones/1', 'Chicago State Cougars'],
    ['/ncaa-men/oklahoma-state-cowboys-iowa-state-cyclones/1', 'Oklahoma State Cowgirls'],
    ['/ncaa-men/jackson-state-tigers-iowa-state-cyclones/1', 'Jackson State Tigers'],
  ]) {
    const options = schoolOptions('womens-basketball', 'iowa-state-cyclones', opponent);
    assert.equal(selectListingLink([link(pathname)], options).failure, 'link_not_found', pathname);
  }
});

test('the folder settles a day when both sports play the same school', () => {
  const links = [
    link('/ncaa-men/jackson-state-tigers-alcorn-state-braves/1'),
    link('/ncaa-women/jackson-state-tigers-alcorn-state-braves/2'),
  ];
  for (const [sport, id] of [['mens-basketball', 1], ['womens-basketball', 2]]) {
    const selection = selectListingLink(links, schoolOptions(sport, 'alcorn-state-braves', 'Jackson State Tigers'));
    assert.match(selection.link?.href ?? '', new RegExp(`/${id}$`), sport);
  }
});

test('in a folder both sports share, or one no sport claims, the opponent decides', () => {
  for (const folder of ['ncaab', 'stream']) {
    const options = schoolOptions('womens-basketball', 'iowa-state-cyclones', 'Chicago State Cougars');
    const mens = link(`/${folder}/north-carolina-central-eagles-iowa-state-cyclones/1`);
    const womens = link(`/${folder}/chicago-state-cougars-iowa-state-cyclones/2`);
    assert.equal(selectListingLink([mens], options).failure, 'opponent_not_found', folder);
    assert.equal(selectListingLink([mens, womens], options).link, womens, folder);
  }
});

test('an opponent the listing spells its own way still counts as named', () => {
  for (const [slug, opponentName, pathname, opponentSlugs] of [
    ['iowa-hawkeyes', 'UConn Huskies', '/ncaa-women/iowa-hawkeyes-connecticut-huskies/1'],
    ['michigan-wolverines', 'Detroit Mercy Titans', '/ncaa-women/detroit-titans-michigan-wolverines/1'],
    ['ohio-state-buckeyes', 'Prairie View A&M Panthers', '/ncaa-women/prairie-view-a-and-m-panthers-ohio-state-buckeyes/1'],
    ['iowa-state-cyclones', "St. John's Red Storm", '/ncaa-women/iowa-state-cyclones-st-johns-red-storm/1'],
    // ESPN names the women's team; the listing uses the school's catalog name.
    ['iowa-state-cyclones', 'Wyoming Cowgirls', '/ncaa-women/wyoming-cowboys-iowa-state-cyclones/1', ['wyoming-cowboys']],
  ]) {
    const options = schoolOptions('womens-basketball', slug, opponentName, { opponentSlugs });
    assert.ok(selectListingLink([link(pathname)], options).link, opponentName);
  }
});

test('a shared mascot does not make another catalog team the opponent', () => {
  const selection = selectListingLink(
    [link('/ncaa-women/byu-cougars-iowa-state-cyclones/1')],
    schoolOptions('womens-basketball', 'iowa-state-cyclones', 'Chicago State Cougars'),
  );
  assert.equal(selection.failure, 'opponent_not_found');
});

test('a link may match any one alternative needle, and a grouped alternative needs all of its own', () => {
  const uconn = { hrefNeedles: ['uconn-huskies', 'connecticut-huskies'], opponentName: 'Iowa Hawkeyes', requireOpponent: true };
  for (const slug of uconn.hrefNeedles) {
    assert.ok(selectListingLink([link(`/ncaa-women/iowa-hawkeyes-${slug}/1`)], uconn).link, slug);
  }
  assert.equal(selectListingLink([link('/ncaa-women/iowa-hawkeyes-washington-huskies/1')], uconn).failure, 'link_not_found');

  const grouped = { hrefNeedles: [['iowa-state-cyclones', 'women']] };
  assert.ok(selectListingLink([link('/women/iowa-state-cyclones/1')], grouped).link);
  assert.equal(selectListingLink([link('/men/iowa-state-cyclones/1')], grouped).failure, 'link_not_found');
  assert.equal(selectListingLink([link('/women/drake-bulldogs/1')], grouped).failure, 'link_not_found');
});

test('the opponent narrows several needle matches by default', () => {
  const selection = selectListingLink(
    [
      link('/ncaaf/iowa-state-cyclones-kansas-state-wildcats/1'),
      link('/ncaab/iowa-state-cyclones-drake-bulldogs/2'),
    ],
    { hrefNeedles: ['iowa-state-cyclones'], opponentName: 'Drake Bulldogs' },
  );
  assert.equal(selection.link?.href, `${LISTING}/ncaab/iowa-state-cyclones-drake-bulldogs/2`);
});

test('a doubleheader with two links for the same opponent fails as ambiguous', () => {
  const selection = selectListingLink(
    [
      link('/mlb/detroit-tigers-cleveland-guardians/111'),
      link('/mlb/detroit-tigers-cleveland-guardians/222'),
    ],
    { hrefNeedles: ['cleveland-guardians'], opponentName: 'Detroit Tigers' },
  );
  assert.equal(selection.failure, 'ambiguous_link');
  assert.equal(selection.matches.length, 2);
});

test('duplicate anchors and team navigation links do not make the choice ambiguous', () => {
  const selection = selectListingLink(
    [
      link('/team/cleveland-guardians'),
      link('/mlb/detroit-tigers-cleveland-guardians/111', 'Tigers vs Guardians'),
      link('/mlb/detroit-tigers-cleveland-guardians/111/', 'Watch'),
    ],
    { hrefNeedles: ['cleveland-guardians'], opponentName: 'Detroit Tigers' },
  );
  assert.equal(selection.link?.href, `${LISTING}/mlb/detroit-tigers-cleveland-guardians/111`);
});

test('no matching link, no opponent, and no needles each fail clearly', () => {
  assert.equal(
    selectListingLink([link('/mlb/a-b/1')], { hrefNeedles: ['cleveland-guardians'] }).failure,
    'link_not_found',
  );
  assert.equal(
    selectListingLink([link('/mlb/boston-red-sox-cleveland-guardians/1')], {
      hrefNeedles: ['cleveland-guardians'],
      opponentName: 'Detroit Tigers',
      requireOpponent: true,
    }).failure,
    'opponent_not_found',
  );
  assert.equal(selectListingLink([link('/mlb/x/1')], { hrefNeedles: ['', '  '] }).failure, 'config_missing');
  assert.equal(selectListingLink([link('/mlb/x/1')], {}).failure, 'config_missing');
});

test('requireOpponent false accepts exactly one needle match', () => {
  const options = {
    hrefNeedles: ['cleveland-guardians'],
    opponentName: 'Detroit Tigers',
    requireOpponent: false,
  };
  assert.ok(selectListingLink([link('/mlb/tigres-cleveland-guardians/1')], options).link);
  assert.equal(
    selectListingLink([link('/x/cleveland-guardians/1'), link('/y/cleveland-guardians/2')], options).failure,
    'ambiguous_link',
  );
});

test('the extractor reports missing needles instead of assuming a team', async () => {
  const source = await readFile(extractSourcePath, 'utf8');
  assert.equal(source.includes("'cleveland-guardians'"), false);
  const result = await extractFromListing(`${LISTING}/live`, { hrefNeedles: [] });
  assert.equal(result.found, false);
  assert.equal(result.failure, 'config_missing');
});

test('only http(s) links can be selected', () => {
  const needles = { hrefNeedles: ['cleveland-guardians'] };
  for (const href of ['file:///etc/cleveland-guardians', 'data:text/html,cleveland-guardians', 'ftp://a.test/cleveland-guardians']) {
    assert.equal(selectListingLink([{ href, score: 13 }], needles).failure, 'link_not_found', href);
  }
  assert.ok(selectListingLink([{ href: 'http://a.test/cleveland-guardians', score: 13 }], needles).link);
});

test('http provider URLs are upgraded to https', () => {
  assert.equal(
    httpsProviderUrl('http://gooz.aapmains.net/new-stream-embed/56072?ad=111'),
    'https://gooz.aapmains.net/new-stream-embed/56072?ad=111',
  );
  assert.equal(httpsProviderUrl('http://other.example.com/x'), 'http://other.example.com/x');
});

test('log lines never carry the listing host', () => {
  const hosts = new Set(['listing.example.test']);
  assert.equal(describeUrlForLog(`${LISTING}/mlb/a-b/1?x=1`, hosts), '/mlb/a-b/1');
  assert.equal(describeUrlForLog('https://www.listing.example.test/live', hosts), '/live');
  assert.equal(
    describeUrlForLog('https://www.youtube.com/live_chat?v=1&embed_domain=listing.example.test', hosts),
    'https://www.youtube.com/live_chat',
  );
  assert.equal(
    redactHosts('page.goto: Timeout navigating to "https://listing.example.test/live"', hosts),
    'page.goto: Timeout navigating to "https://[listing]/live"',
  );
});

class FakePage extends EventEmitter {
  constructor() {
    super();
    this.main = {};
  }

  mainFrame() {
    return this.main;
  }
}

function fakeRequest(page, url, { navigation = false } = {}) {
  return {
    frame: () => page.mainFrame(),
    isNavigationRequest: () => navigation,
    url: () => url,
  };
}

function fakeResponse(request, body, delay) {
  return {
    request: () => request,
    text: () => new Promise((resolve) => setTimeout(() => resolve(body), delay)),
    url: () => request.url(),
  };
}

test('provider URLs seen on the listing are dropped once the game page commits', async () => {
  const page = new FakePage();
  const capture = createPlayerCapture(page, `${LISTING}/live`);
  const listingEmbed = 'https://gooz.aapmains.net/new-stream-embed/11111';
  const gameEmbed = 'https://gooz.aapmains.net/new-stream-embed/22222';

  page.emit('request', fakeRequest(page, listingEmbed));
  assert.deepEqual(capture.urls(), [listingEmbed]);

  // A slow listing request that finishes after the game page commits.
  const lateListing = fakeRequest(page, `${LISTING}/api/rows`);
  page.emit('request', lateListing);

  capture.armForNavigation();
  const navigation = fakeRequest(page, `${LISTING}/mlb/a-b/1`, { navigation: true });
  page.emit('request', navigation);
  page.emit('response', fakeResponse(navigation, `<iframe src="${gameEmbed}"></iframe>`, 5));
  page.emit('framenavigated', page.mainFrame());
  page.emit('response', fakeResponse(lateListing, `"${listingEmbed}?ad=111"`, 10));

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(capture.urls(), [gameEmbed]);

  // A later same-document navigation does not reset again.
  page.emit('framenavigated', page.mainFrame());
  assert.deepEqual(capture.urls(), [gameEmbed]);
});

test('only EXTRACT_BROWSER_CHANNEL=chrome picks a browser channel', () => {
  assert.equal(browserChannel({ EXTRACT_BROWSER_CHANNEL: 'chrome' }), 'chrome');
  assert.equal(browserChannel({ EXTRACT_BROWSER_CHANNEL: ' chrome ' }), 'chrome');
  assert.equal(browserChannel({ EXTRACT_BROWSER_CHANNEL: 'msedge' }), undefined);
  assert.equal(browserChannel({}), undefined);
});

test('the chrome channel is tried first and the bundled browser is the fallback', async () => {
  const launches = [];
  const browser = {};
  const chromium = {
    launch: async (options) => {
      launches.push(options.channel);
      if (options.channel) {
        throw new Error('chrome is not installed');
      }
      return browser;
    },
  };
  const launched = await launchExtractBrowser({
    chromium,
    env: { EXTRACT_BROWSER_CHANNEL: 'chrome', PATH: '/usr/bin' },
  });
  assert.equal(launched, browser);
  assert.deepEqual(launches, ['chrome', undefined]);

  launches.length = 0;
  await launchExtractBrowser({ chromium, env: { PATH: '/usr/bin' } });
  assert.deepEqual(launches, [undefined]);
});

test('the user agent names the major version the browser reports', async () => {
  assert.equal(browserMajorVersion({ version: () => '151.0.7390.54' }), 151);
  assert.equal(browserMajorVersion({ version: () => 'unknown' }), undefined);
  assert.equal(browserMajorVersion({}), undefined);
  assert.equal(chromeUserAgent(), EXTRACT_USER_AGENT);

  let options;
  const browser = {
    newContext: async (received) => {
      options = received;
      return {};
    },
    version: () => '151.0.7390.54',
  };
  await newExtractContext(browser);
  assert.match(options.userAgent, /Windows NT 10\.0/);
  assert.match(options.userAgent, /Chrome\/151\.0\.0\.0 /);

  await newExtractContext({ ...browser, version: () => '' });
  assert.equal(options.userAgent, EXTRACT_USER_AGENT);
});

test('media and binary response bodies are never scanned', () => {
  const typed = (type) => ({ headers: () => ({ 'content-type': type }) });
  for (const type of ['image/png', 'video/mp2t', 'audio/aac', 'font/woff2', 'application/octet-stream', 'application/vnd.apple.mpegurl', 'application/dash+xml', 'application/wasm']) {
    assert.equal(isUnscannedBody(typed(type)), true, type);
  }
  for (const type of ['text/html; charset=utf-8', 'application/javascript', 'application/json', '']) {
    assert.equal(isUnscannedBody(typed(type)), false, type);
  }
  assert.equal(isUnscannedBody({}), false);
  assert.equal(isUnscannedBody({ headers: () => { throw new Error('gone'); } }), false);
});
