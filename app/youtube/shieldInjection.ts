// Page script for the YouTube module. It runs at document start on youtube.com hosts and
// removes ads and Shorts before the page draws them:
// - ad fields are pruned from every player and feed response (inline data, JSON.parse,
//   fetch, and XHR), so the player never schedules an ad break;
// - ad and tracking requests resolve empty;
// - an ad the player still shows (one stitched into the stream) is muted, skipped to its
//   end, or skipped with the player's own button;
// - a style sheet hides ad slots, promoted cards, Shorts shelves and the Shorts tab;
// - a Shorts link opens the same video in the normal watch page;
// - pulling down at the top of a page other than a watch page loads it again;
// - a video watched before starts where it was left.
// `window.__DANNER_YT_SHIELD__` counts each action so a harness can read it.

export const SHIELD_SOURCE = 'danner-youtube';

export const YOUTUBE_SHIELD = `
(function () {
  var host = window.location.hostname;
  if (host !== 'youtube.com' && !/\\.youtube\\.com$/.test(host)) {
    return;
  }
  if (window.__DANNER_YT_SHIELD__) {
    return;
  }
  // early: the shield started before any of the page's scripts.
  var stats = {
    blocked: 0,
    early: document.scripts.length === 0,
    hidden: 0,
    pruned: 0,
    shorts: 0,
    skipped: 0,
    version: 3
  };
  window.__DANNER_YT_SHIELD__ = stats;

  var AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams', 'adBreakParams', 'upsellDialogRenderer'];
  var AD_ITEM_KEYS = [
    'adSlotRenderer',
    'promotedSparklesWebRenderer',
    'promotedSparklesTextSearchRenderer',
    'promotedVideoRenderer',
    'searchPyvRenderer',
    'displayAdRenderer',
    'bannerPromoRenderer',
    'statementBannerRenderer',
    'mealbarPromoRenderer',
    'brandVideoShelfRenderer',
    'brandVideoSingletonRenderer',
    'merchandiseShelfRenderer',
    'adPlacementRenderer',
    'backstagePostThreadRenderer',
    'backstagePostRenderer',
    'postRenderer',
    'sharedPostRenderer',
    'miniGameCardViewModel',
    'radioRenderer',
    'compactRadioRenderer'
  ];
  // A feed section built around posts, Playables, or the watch-history shelf ("Watch it
  // again", whose View all opens the history feed) goes whole, header included.
  var SECTION_MARKER = /"(backstagePostThreadRenderer|backstagePostRenderer|sharedPostRenderer|miniGameCardViewModel)"|"\\/playables|"browseId":"FEhistory"|"\\/feed\\/history|"(text|content|simpleText)":"Watch it again"/;
  var MARKER = /"(adPlacements|upsellDialogRenderer|richSectionRenderer|backstagePost|sharedPostRenderer|postRenderer|miniGameCardViewModel|adSlots|playerAds|adSlotRenderer|promotedSparkles|promotedVideoRenderer|searchPyvRenderer|displayAdRenderer|bannerPromoRenderer|statementBannerRenderer|mealbarPromoRenderer|adClientParams|brandVideo|merchandiseShelfRenderer|adBreakHeartbeatParams|radioRenderer|compactRadioRenderer|contentId":"RD)/;
  var DATA_URL = /\\/youtubei\\/v1\\/(player|next|browse|search|reel|get_watch|guide|navigation\\/resolve_url)|\\/(watch|playlist)\\?|[?&]pbj=1/;
  var AD_URL = /\\/pagead\\/|\\/api\\/stats\\/ads|\\/ptracking|\\/get_midroll_|doubleclick\\.net|googleadservices\\.com|googlesyndication\\.com|\\/youtubei\\/v1\\/player\\/ad_break|\\/pcs\\/activeview|\\/ad_data_204|\\/generate_204\\?.*ad_/;

  function hasAdItem(value) {
    if (!value || typeof value !== 'object') {
      return false;
    }
    for (var i = 0; i < AD_ITEM_KEYS.length; i += 1) {
      if (Object.prototype.hasOwnProperty.call(value, AD_ITEM_KEYS[i])) {
        return true;
      }
    }
    // A Mix: an automatic playlist, such as My Mix, whose id starts with RD.
    var lockup = value.lockupViewModel;
    if (lockup && typeof lockup.contentId === 'string' && /^RD/.test(lockup.contentId)) {
      return true;
    }
    var rich = value.richItemRenderer && value.richItemRenderer.content;
    if (rich && hasAdItem(rich)) {
      return true;
    }
    if (value.richSectionRenderer) {
      try {
        if (SECTION_MARKER.test(JSON.stringify(value.richSectionRenderer))) {
          return true;
        }
      } catch (_) {}
    }
    var reel = value.command && value.command.reelWatchEndpoint;
    if (reel && reel.adClientParams && reel.adClientParams.isAd) {
      return true;
    }
    return false;
  }

  function prune(value, depth) {
    if (!value || typeof value !== 'object' || depth > 60) {
      return value;
    }
    if (Array.isArray(value)) {
      for (var i = value.length - 1; i >= 0; i -= 1) {
        if (hasAdItem(value[i])) {
          value.splice(i, 1);
          stats.pruned += 1;
        } else {
          prune(value[i], depth + 1);
        }
      }
      return value;
    }
    for (var k = 0; k < AD_KEYS.length; k += 1) {
      if (Object.prototype.hasOwnProperty.call(value, AD_KEYS[k])) {
        try {
          delete value[AD_KEYS[k]];
          stats.pruned += 1;
        } catch (_) {}
      }
    }
    for (var key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        var child = value[key];
        if (child && typeof child === 'object') {
          prune(child, depth + 1);
        }
      }
    }
    return value;
  }

  function pruneText(text) {
    if (typeof text !== 'string' || !MARKER.test(text)) {
      return text;
    }
    var prefix = '';
    var body = text;
    var guard = /^\\)\\]\\}'\\s*/.exec(text);
    if (guard) {
      prefix = guard[0];
      body = text.slice(prefix.length);
    }
    try {
      return prefix + JSON.stringify(prune(nativeParse(body), 0));
    } catch (_) {
      stats.pruned += 1;
      return text
        .replace(/"adPlacements"/g, '"no_ads"')
        .replace(/"adSlots"/g, '"no_ads"')
        .replace(/"playerAds"/g, '"no_ads"');
    }
  }

  var nativeParse = JSON.parse;
  JSON.parse = function (text, reviver) {
    var result = nativeParse.apply(this, arguments);
    if (typeof text === 'string' && result && typeof result === 'object' && MARKER.test(text)) {
      prune(result, 0);
    }
    return result;
  };

  ['ytInitialPlayerResponse', 'ytInitialData', 'playerResponse'].forEach(function (name) {
    var current = window[name];
    if (current && typeof current === 'object') {
      prune(current, 0);
    }
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: function () {
          return current;
        },
        set: function (next) {
          current = next && typeof next === 'object' ? prune(next, 0) : next;
        }
      });
    } catch (_) {}
  });

  function urlOf(input) {
    try {
      if (typeof input === 'string') {
        return input;
      }
      if (input && typeof input.url === 'string') {
        return input.url;
      }
      return String(input);
    } catch (_) {
      return '';
    }
  }

  var nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      var url = urlOf(input);
      if (AD_URL.test(url)) {
        stats.blocked += 1;
        return Promise.resolve(new Response('', { status: 204 }));
      }
      var pending = nativeFetch.apply(this, arguments);
      if (!DATA_URL.test(url)) {
        return pending;
      }
      return pending.then(function (response) {
        if (!response || !response.ok) {
          return response;
        }
        return response.clone().text().then(function (text) {
          var next = pruneText(text);
          if (next === text) {
            return response;
          }
          var replaced = new Response(next, {
            headers: response.headers,
            status: response.status,
            statusText: response.statusText
          });
          try {
            Object.defineProperties(replaced, {
              redirected: { value: response.redirected },
              type: { value: response.type },
              url: { value: response.url }
            });
          } catch (_) {}
          return replaced;
        }, function () {
          return response;
        });
      });
    };
  }

  var xhrProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (xhrProto) {
    var nativeOpen = xhrProto.open;
    var nativeSend = xhrProto.send;
    xhrProto.open = function (method, url) {
      this.__dannerUrl = urlOf(url);
      return nativeOpen.apply(this, arguments);
    };
    xhrProto.send = function () {
      if (this.__dannerUrl && AD_URL.test(this.__dannerUrl)) {
        stats.blocked += 1;
        var request = this;
        try {
          Object.defineProperty(request, 'readyState', { configurable: true, value: 4 });
          Object.defineProperty(request, 'status', { configurable: true, value: 204 });
        } catch (_) {}
        setTimeout(function () {
          try {
            request.dispatchEvent(new Event('readystatechange'));
            request.dispatchEvent(new Event('load'));
            request.dispatchEvent(new Event('loadend'));
          } catch (_) {}
        }, 0);
        return undefined;
      }
      return nativeSend.apply(this, arguments);
    };
    ['responseText', 'response'].forEach(function (name) {
      var descriptor = Object.getOwnPropertyDescriptor(xhrProto, name);
      if (!descriptor || !descriptor.get) {
        return;
      }
      Object.defineProperty(xhrProto, name, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () {
          var value = descriptor.get.call(this);
          if (this.readyState !== 4 || !this.__dannerUrl || !DATA_URL.test(this.__dannerUrl)) {
            return value;
          }
          if (this.__dannerCache && this.__dannerCache.raw === value) {
            return this.__dannerCache.next;
          }
          var next = value;
          if (typeof value === 'string') {
            next = pruneText(value);
          } else if (value && typeof value === 'object' && !(value instanceof ArrayBuffer) && !(value instanceof Blob)) {
            next = prune(value, 0);
          }
          this.__dannerCache = { next: next, raw: value };
          return next;
        }
      });
    });
  }

  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url) {
      if (AD_URL.test(urlOf(url))) {
        stats.blocked += 1;
        return true;
      }
      return nativeBeacon.apply(navigator, arguments);
    };
  }

  var HIDE = [
    'ad-slot-renderer',
    'ytm-ad-slot-renderer',
    'ytm-companion-ad-renderer',
    'ytm-companion-slot',
    'ytm-promoted-sparkles-web-renderer',
    'ytm-promoted-sparkles-text-search-renderer',
    'ytm-promoted-video-renderer',
    'ytm-search-pyv-renderer',
    'ytm-display-ad-renderer',
    'ytm-banner-promo-renderer',
    'ytm-mealbar-promo-renderer',
    'ytm-statement-banner-renderer',
    'ytm-paid-content-overlay-renderer',
    'ytm-merch-shelf-renderer',
    'ytm-brand-video-shelf-renderer',
    'ytm-brand-video-singleton-renderer',
    'ytm-rich-item-renderer:has(> ad-slot-renderer)',
    'ytm-rich-item-renderer:has(ytm-ad-slot-renderer)',
    'ytm-item-section-renderer:has(> lazy-list > ad-slot-renderer:only-child)',
    '.ytp-ad-module',
    '.ytp-ad-overlay-container',
    '.ytp-ad-player-overlay',
    '.ytp-featured-product',
    '.ytp-suggested-action',
    'ytm-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    'ytm-enforcement-message-view-model',
    'ytm-upsell-dialog-renderer',
    'ytm-backstage-post-thread-renderer',
    'ytm-backstage-post-renderer',
    'ytm-rich-item-renderer:has(ytm-backstage-post-thread-renderer)',
    'ytm-rich-item-renderer:has(ytm-backstage-post-renderer)',
    'ytm-rich-section-renderer:has(ytm-backstage-post-thread-renderer)',
    'ytm-rich-section-renderer:has(ytm-backstage-post-renderer)',
    'mini-game-card-view-model',
    'ytm-rich-item-renderer:has(mini-game-card-view-model)',
    'ytm-rich-section-renderer:has(mini-game-card-view-model)',
    'ytm-rich-section-renderer:has(a[href^="/playables"])',
    'ytm-rich-section-renderer:has(a[href^="/feed/history"])',
    'ytm-mealbar.mealbar-promo-renderer',
    'a[href^="intent:"]',
    'ytm-button-renderer:has(a[href^="intent:"])',
    'ytm-button-renderer:has(a[href*="open_app"])',
    'ytm-button-renderer:has(a[href*="apps.apple.com"])',
    'ytm-reel-shelf-renderer',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytm-rich-section-renderer:has(ytm-reel-shelf-renderer)',
    'ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model)',
    'ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model-v2)',
    'grid-shelf-view-model:has(ytm-shorts-lockup-view-model)',
    'grid-shelf-view-model:has(ytm-shorts-lockup-view-model-v2)',
    'ytm-rich-item-renderer:has(a[href^="/shorts/"])',
    'ytm-video-with-context-renderer:has(a[href^="/shorts/"])',
    'ytm-compact-video-renderer:has(a[href^="/shorts/"])',
    'ytm-pivot-bar-item-renderer:has(.pivot-shorts)',
    'ytm-pivot-bar-item-renderer:has([class*="shorts" i])',
    'ytm-chip-cloud-chip-renderer:has(a[href*="/shorts"])',
    'ytm-radio-renderer',
    'ytm-compact-radio-renderer',
    'ytm-rich-item-renderer:has(a[href*="list=RD"])',
    'ytm-video-with-context-renderer:has(a[href*="list=RD"])',
    'ytm-compact-video-renderer:has(a[href*="list=RD"])'
  ];
  // One rule per selector, so a selector this engine cannot parse drops only itself.
  // The app already keeps the page clear of the system bars, but Android WebViews still
  // report their size as safe-area insets, so the page's own inset padding is removed.
  var css = HIDE.map(function (selector) {
    return selector + ' { display: none !important; }';
  }).concat([
    'body, ytm-pivot-bar-renderer { padding-left: 0 !important; padding-right: 0 !important; padding-bottom: 0 !important; }',
    '[has-pivot-bar="true"] c3-toast, .ytSnackbarContainerPivotBar { --safe-area-inset-bottom: 0px !important; }',
    '.ytMiniAppContainerViewModelHost { bottom: 0 !important; }'
  ]).join('\\n');

  function ensureStyle() {
    var root = document.head || document.documentElement;
    if (!root || document.getElementById('danner-yt-shield')) {
      return;
    }
    var style = document.createElement('style');
    style.id = 'danner-yt-shield';
    style.textContent = css;
    root.appendChild(style);
  }
  ensureStyle();
  document.addEventListener('DOMContentLoaded', ensureStyle);

  function shortsId(path) {
    var match = /^\\/shorts\\/([A-Za-z0-9_-]{6,})/.exec(path || '');
    return match ? match[1] : undefined;
  }

  function watchUrl(id) {
    return '/watch?v=' + id;
  }

  function leaveShorts() {
    var id = shortsId(window.location.pathname);
    if (id) {
      stats.shorts += 1;
      window.location.replace(watchUrl(id));
      return true;
    }
    return false;
  }
  leaveShorts();

  ['pushState', 'replaceState'].forEach(function (name) {
    var native = history[name];
    history[name] = function (state, title, url) {
      if (url) {
        var target;
        try {
          target = new URL(String(url), window.location.href);
        } catch (_) {}
        var id = target && shortsId(target.pathname);
        if (id) {
          stats.shorts += 1;
          window.location.assign(watchUrl(id));
          return undefined;
        }
      }
      return native.apply(this, arguments);
    };
  });

  document.addEventListener('click', function (event) {
    var node = event.target;
    while (node && node !== document) {
      if (node.tagName === 'A' && node.getAttribute('href')) {
        var id;
        try {
          id = shortsId(new URL(node.getAttribute('href'), window.location.href).pathname);
        } catch (_) {}
        if (id) {
          event.preventDefault();
          event.stopImmediatePropagation();
          stats.shorts += 1;
          window.location.assign(watchUrl(id));
        }
        return;
      }
      node = node.parentNode;
    }
  }, true);
  window.addEventListener('popstate', leaveShorts);

  // Pull to refresh, which the mobile site leaves to the browser: on a page scrolled to the
  // top, pulling down far enough and letting go loads the page again. Not on a watch, live,
  // or Shorts page, in fullscreen, while typing, or inside an open sheet or menu.
  var PULL_DISTANCE = 70;
  var PULL_BLOCKERS = '[role="dialog"], dialog, tp-yt-paper-dialog, ytm-bottom-sheet-renderer, ytm-menu-popup-renderer, .YtWebScrimDialogContainer, .bottom-sheet-container, ytm-engagement-panel-section-list-renderer, ytm-search';
  var pull;
  var pullBadge;

  function scrolledTop() {
    return (window.scrollY || (document.scrollingElement && document.scrollingElement.scrollTop) || 0) <= 0;
  }

  function pullAllowed(target) {
    if (/^\\/(watch|live|shorts)\\b/.test(window.location.pathname) || document.fullscreenElement || !scrolledTop()) {
      return false;
    }
    var active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
      return false;
    }
    try {
      if (window.getComputedStyle(document.body).overflowY === 'hidden') {
        return false;
      }
    } catch (_) {}
    for (var node = target; node && node.nodeType === 1 && node !== document.body; node = node.parentNode) {
      if ((node.matches && node.matches(PULL_BLOCKERS)) || node.scrollTop > 0) {
        return false;
      }
    }
    return true;
  }

  function showPull(distance) {
    if (!pullBadge) {
      pullBadge = document.createElement('div');
      pullBadge.id = 'danner-pull';
      pullBadge.textContent = '\\u21bb';
      pullBadge.style.cssText = 'position:fixed;top:0;left:50%;z-index:2147483647;width:40px;height:40px;margin-left:-20px;' +
        'border-radius:20px;background:#fff;font:bold 24px/40px sans-serif;text-align:center;' +
        'box-shadow:0 1px 6px rgba(0,0,0,.35);pointer-events:none;opacity:0;transition:opacity .15s;';
      document.documentElement.appendChild(pullBadge);
    }
    var ready = distance >= PULL_DISTANCE;
    pullBadge.style.color = ready ? '#f00' : '#606060';
    pullBadge.style.opacity = '1';
    pullBadge.style.transform = 'translateY(' + (Math.min(distance, PULL_DISTANCE * 1.4) - 30) + 'px) rotate(' + Math.round(distance * 4) + 'deg)';
  }

  function hidePull() {
    if (pullBadge) {
      pullBadge.style.opacity = '0';
    }
  }

  var passive = { capture: true, passive: true };
  document.addEventListener('touchstart', function (event) {
    pull = undefined;
    if (event.touches.length === 1 && pullAllowed(event.target)) {
      pull = { distance: 0, x: event.touches[0].clientX, y: event.touches[0].clientY };
    }
  }, passive);
  document.addEventListener('touchmove', function (event) {
    if (!pull) {
      return;
    }
    var dx = event.touches[0].clientX - pull.x;
    var dy = event.touches[0].clientY - pull.y;
    if (Math.abs(dx) + Math.abs(dy) < 10 && !pull.distance) {
      return;
    }
    if (event.touches.length !== 1 || dy <= 0 || Math.abs(dx) > dy || !scrolledTop()) {
      pull = undefined;
      hidePull();
      return;
    }
    pull.distance = dy / 2;
    showPull(pull.distance);
  }, passive);
  function endPull() {
    var done = pull && pull.distance >= PULL_DISTANCE;
    pull = undefined;
    if (!done) {
      hidePull();
      return;
    }
    stats.refreshed = (stats.refreshed || 0) + 1;
    showPull(PULL_DISTANCE);
    window.location.reload();
  }
  document.addEventListener('touchend', endPull, passive);
  document.addEventListener('touchcancel', function () {
    pull = undefined;
    hidePull();
  }, passive);

  var SKIP_BUTTONS = '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytp-ad-skip-button-container button, .ytp-ad-skip-button-slot button';
  var restore;

  function handleAd() {
    var player = document.querySelector('.html5-video-player');
    var video = player && player.querySelector('video');
    var showing = !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
    if (!video) {
      return;
    }
    if (showing) {
      if (!restore) {
        restore = { muted: video.muted, rate: video.playbackRate };
        stats.skipped += 1;
      }
      video.muted = true;
      try {
        video.playbackRate = 16;
      } catch (_) {}
      if (isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.1) {
        try {
          video.currentTime = video.duration;
        } catch (_) {}
      }
      var button = document.querySelector(SKIP_BUTTONS);
      if (button) {
        button.click();
      }
    } else if (restore) {
      video.muted = restore.muted;
      video.playbackRate = restore.rate === 16 ? 1 : restore.rate;
      restore = undefined;
    }
  }

  // A prompt to open the YouTube app is closed with its own close control, else hidden, and
  // the video it paused resumes.
  var PROMPTS = '[role="dialog"], dialog, tp-yt-paper-dialog, ytm-dialog, ytm-bottom-sheet-renderer, .YtWebScrimDialogContainer, .bottom-sheet-container, ytm-popup-container > *';
  var APP_LINK = 'a[href^="intent:"], a[href*="open_app"], a[href*="apps.apple.com"], a[href^="youtube:"], a[href^="vnd.youtube"]';
  var APP_TEXT = /Watch in (the )?YouTube app|Open (the )?(YouTube )?app|Get the best experience/i;

  function dismissAppPrompts() {
    var dismissed = false;
    var prompts = document.querySelectorAll(PROMPTS);
    for (var i = 0; i < prompts.length; i += 1) {
      var prompt = prompts[i];
      if (prompt.getAttribute('data-danner-hidden') || prompt.getBoundingClientRect().height === 0) {
        continue;
      }
      if (!prompt.querySelector(APP_LINK) && !APP_TEXT.test(prompt.textContent || '')) {
        continue;
      }
      var close = prompt.querySelector('button[aria-label*="close" i], button[aria-label*="dismiss" i], [aria-label="Close"], .close-button');
      if (close) {
        close.click();
      }
      prompt.style.setProperty('display', 'none', 'important');
      prompt.setAttribute('data-danner-hidden', '1');
      dismissed = true;
    }
    if (dismissed) {
      stats.hidden += 1;
      var scrims = document.querySelectorAll('.YtWebScrimHost, ytm-scrim, .scrim, .ytm-bottom-sheet-overlay-renderer-container');
      for (var s = 0; s < scrims.length; s += 1) {
        scrims[s].style.setProperty('display', 'none', 'important');
      }
      var video = document.querySelector('.html5-video-player video');
      if (video && video.paused && !video.ended && video.currentTime < 1) {
        video.play().catch(function () {});
      }
    }
  }

  // The mobile site draws the red bar of a partly watched video, but the link it opens can lack a
  // start time, and the video then begins again at 0:00. Signed out, YouTube keeps no position at
  // all. So the page saves where each video was left, and reads the bars for a video that was
  // watched on another device.
  var RESUME_KEY = 'danner-resume';
  var BARS_KEY = 'danner-bars';
  var RESUME_LIMIT = 200;
  var BAR_SELECTOR = '[class*="ResumePlayback" i][style*="width"], [class*="resume-playback" i][style*="width"], [class*="ProgressBar" i][style*="width"]';
  var visit;

  function readStore(area, key) {
    try {
      var value = nativeParse(window[area].getItem(key) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (_) {
      return {};
    }
  }

  function writeStore(area, key, value) {
    var ids = Object.keys(value);
    if (ids.length > RESUME_LIMIT) {
      ids.sort(function (a, b) {
        return value[a].at - value[b].at;
      }).slice(0, ids.length - RESUME_LIMIT).forEach(function (id) {
        delete value[id];
      });
    }
    try {
      window[area].setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function watchIdOf(href) {
    try {
      var url = new URL(href, window.location.href);
      return url.pathname === '/watch' ? url.searchParams.get('v') || undefined : undefined;
    } catch (_) {
      return undefined;
    }
  }

  // The video a bar belongs to: the only one linked from the nearest element around the bar that
  // links to any.
  function barVideoId(bar) {
    var node = bar;
    for (var depth = 0; node && node.querySelectorAll && depth < 12; depth += 1) {
      var links = node.tagName === 'A' ? [node] : node.querySelectorAll('a[href*="/watch?"]');
      var id;
      for (var i = 0; i < links.length; i += 1) {
        var next = watchIdOf(links[i].getAttribute('href'));
        if (next && id && next !== id) {
          return undefined;
        }
        id = next || id;
      }
      if (id) {
        return id;
      }
      node = node.parentNode;
    }
    return undefined;
  }

  function noteBars() {
    var bars = document.querySelectorAll(BAR_SELECTOR);
    if (bars.length === 0) {
      return;
    }
    var known = readStore('sessionStorage', BARS_KEY);
    var changed = false;
    for (var i = 0; i < bars.length; i += 1) {
      var width = /^([\\d.]+)%$/.exec((bars[i].style && bars[i].style.width) || '');
      if (!width || (bars[i].closest && bars[i].closest('.html5-video-player, #player-container-id, ytm-player'))) {
        continue;
      }
      var id = barVideoId(bars[i]);
      var percent = Number(width[1]);
      if (id && percent > 0 && !(known[id] && known[id].percent === percent)) {
        known[id] = { at: Date.now(), percent: percent };
        changed = true;
      }
    }
    if (changed) {
      writeStore('sessionStorage', BARS_KEY, known);
    }
  }
  document.addEventListener('touchstart', noteBars, passive);

  // How far a guess from a bar, which is a whole percent, can be off.
  function resumeSlack(length) {
    return Math.max(10, length * 0.02);
  }

  // Seconds to start at; 0 for a video that is new, barely started, or finished.
  function resumePoint(id, length) {
    var bar = readStore('sessionStorage', BARS_KEY)[id];
    var own = readStore('localStorage', RESUME_KEY)[id];
    var position = bar ? (length * Math.min(bar.percent, 100)) / 100 : 0;
    if (own && (!bar || own.at > bar.at || Math.abs(own.position - position) <= resumeSlack(length))) {
      position = own.position;
    }
    return position < 10 || length - position < Math.min(60, length * 0.05) ? 0 : position;
  }

  // A start time in the address, such as t=90, t=90s or t=1h2m3s.
  function addressStart() {
    try {
      var query = new URL(window.location.href).searchParams;
      var parts = /^(?:(\\d+)h)?(?:(\\d+)m)?(?:(\\d+)s?)?$/.exec(query.get('t') || query.get('start') || '');
      return parts ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0) : 0;
    } catch (_) {
      return 0;
    }
  }

  function youTubeStart(response) {
    var config = response.playerConfig && response.playerConfig.playbackStartConfig;
    return Number(config && config.startSeconds) || 0;
  }

  function resumeVideo() {
    var id = watchIdOf(window.location.href);
    if (!id) {
      visit = undefined;
      return;
    }
    if (!visit || visit.id !== id) {
      visit = { id: id, saved: 0, settled: false, sought: 0, tries: 0 };
    }
    var player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    var video = player && player.querySelector('video');
    if (!video || video.readyState < 1 || typeof player.getPlayerResponse !== 'function') {
      return;
    }
    if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) {
      return;
    }
    var response = player.getPlayerResponse() || {};
    var details = response.videoDetails || {};
    var length = Number(details.lengthSeconds) || 0;
    // While the player still holds another video or an ad, the lengths differ.
    if (details.videoId !== id || details.isLive || !length || !(Math.abs(video.duration - length) <= 5)) {
      return;
    }
    var now = Date.now();
    if (!visit.settled) {
      // A start YouTube chose itself stands. One of a few seconds only continues a feed preview.
      var target = addressStart() || youTubeStart(response) >= 30 ? 0 : resumePoint(id, length);
      if (!target || video.currentTime >= target - resumeSlack(length) || visit.tries >= 3) {
        visit.settled = true;
      } else if (now - visit.sought >= 1000) {
        visit.sought = now;
        visit.tries += 1;
        stats.resumed = (stats.resumed || 0) + 1;
        player.seekTo(target, true);
      }
      return;
    }
    if (video.currentTime >= 10 && (video.ended || (!video.paused && now - visit.saved >= 5000))) {
      visit.saved = now;
      var positions = readStore('localStorage', RESUME_KEY);
      positions[id] = { at: now, position: Math.floor(video.currentTime) };
      writeStore('localStorage', RESUME_KEY, positions);
    }
  }

  // A stream with its ads stitched in cannot start once its ad data is removed, and sits at
  // 0:00. A video stuck that way for 5 seconds is loaded again, at most twice, which usually
  // brings a stream without stitched ads.
  var stall = { id: '', since: 0, tries: 0 };
  function recoverStall() {
    if (!/^\\/watch/.test(window.location.pathname)) {
      // The same video opened again later gets its own 5 seconds.
      stall.id = '';
      return;
    }
    var player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    var video = player && player.querySelector('video');
    if (!video || typeof player.getPlayerResponse !== 'function' || typeof player.loadVideoById !== 'function') {
      return;
    }
    var response = player.getPlayerResponse() || {};
    var id = response.videoDetails && response.videoDetails.videoId;
    if (!id || (response.playabilityStatus && response.playabilityStatus.status !== 'OK')) {
      return;
    }
    var now = Date.now();
    if (id !== stall.id) {
      stall = { id: id, since: now, tries: 0 };
    }
    var stuck = !video.paused && video.currentTime < 0.1 && video.readyState < 2;
    if (!stuck) {
      stall.since = now;
      return;
    }
    if (now - stall.since < 5000 || stall.tries >= 3) {
      return;
    }
    stall.tries += 1;
    stall.since = now;
    stats.reloaded = (stats.reloaded || 0) + 1;
    // After two player reloads the whole page loads again, once per video.
    if (stall.tries === 3) {
      var key = 'danner-stall-' + id;
      try {
        if (!sessionStorage.getItem(key)) {
          sessionStorage.setItem(key, '1');
          window.location.reload();
        }
      } catch (_) {}
      return;
    }
    var start = addressStart() || youTubeStart(response) || resumePoint(id, Number(response.videoDetails.lengthSeconds) || 0);
    try {
      player.loadVideoById(id, start);
    } catch (_) {}
  }

  function countHidden() {
    var total = 0;
    HIDE.forEach(function (selector) {
      try {
        total += document.querySelectorAll(selector).length;
      } catch (_) {}
    });
    stats.hidden = total;
  }

  // In-page navigation does not reach the native history state, so the page reports whether
  // it can go back; Android hardware back reads it.
  // It also reports whether a video is playing, so the app keeps the screen awake only then.
  // It reports fullscreen too, so the app turns to landscape for it, and its address, so the app
  // can open the same page again if Android or iOS ends the page's process.
  var reported = '';

  // Whether a video fills the screen: the page's fullscreen, or iPhone's own video player.
  function isFullscreen() {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      return true;
    }
    var all = document.querySelectorAll('video');
    for (var i = 0; i < all.length; i += 1) {
      if (all[i].webkitDisplayingFullscreen) {
        return true;
      }
    }
    return false;
  }

  function onWatchPage() {
    return /^\\/(watch|live)\\b/.test(window.location.pathname);
  }

  // Turning to landscape on a watch page fills the screen with the video, as the YouTube app
  // does. The app turns itself to landscape when the phone is turned, even with rotation
  // locked; the page may enter fullscreen only while it handles that orientation change.
  function enterFullscreen() {
    if (isFullscreen() || !onWatchPage()) {
      return;
    }
    var player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    if (!player) {
      return;
    }
    var target = (player.closest && player.closest('#player-container-id, .player-container, ytm-player')) || player;
    try {
      var request = target.requestFullscreen ? target.requestFullscreen() : target.webkitRequestFullscreen && target.webkitRequestFullscreen();
      if (request && request.catch) {
        request.catch(function () {});
      }
      stats.rotated = (stats.rotated || 0) + 1;
    } catch (_) {}
  }

  function isLandscape() {
    try {
      if (window.screen.orientation && window.screen.orientation.type) {
        return window.screen.orientation.type.indexOf('landscape') === 0;
      }
    } catch (_) {}
    return window.innerWidth > window.innerHeight;
  }

  // Whether the device's own upright position is landscape, as on some tablets. The app's motion
  // sensor measures from that position.
  function isWideDevice() {
    try {
      return isLandscape() === (window.screen.orientation.angle % 180 === 0);
    } catch (_) {
      return false;
    }
  }

  function onOrientation() {
    if (isLandscape()) {
      enterFullscreen();
    }
  }
  try {
    window.screen.orientation.addEventListener('change', onOrientation);
  } catch (_) {
    window.addEventListener('orientationchange', onOrientation);
  }

  // The app calls this when the phone is turned upright again.
  window.__dannerUpright = function () {
    if (!isFullscreen()) {
      return;
    }
    try {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(function () {});
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
    } catch (_) {}
  };

  function reportBack() {
    var canGoBack = !!(window.navigation && window.navigation.canGoBack);
    var fullscreen = isFullscreen();
    var watch = onWatchPage();
    // Muted previews in the feed do not count: only a watch or live page, or fullscreen.
    var playing = false;
    var watching = watch || fullscreen;
    var videos = watching ? document.querySelectorAll('video') : [];
    for (var v = 0; v < videos.length; v += 1) {
      if (!videos[v].paused && !videos[v].ended && videos[v].readyState > 2) {
        playing = true;
      }
    }
    stats.playing = playing;
    stats.fullscreen = fullscreen;
    var address = window.location.href;
    var wide = isWideDevice();
    var state = [canGoBack, playing, fullscreen, watch, wide, address].join(' ');
    if (state === reported || !window.ReactNativeWebView) {
      return;
    }
    reported = state;
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({ address: address, canGoBack: canGoBack, fullscreen: fullscreen, playing: playing, source: 'danner-youtube', watch: watch, wide: wide }));
    } catch (_) {}
  }

  document.addEventListener('fullscreenchange', function () {
    reportBack();
  });
  setInterval(function () {
    ensureStyle();
    handleAd();
    leaveShorts();
    reportBack();
    try {
      dismissAppPrompts();
    } catch (_) {}
    try {
      recoverStall();
    } catch (_) {}
    try {
      resumeVideo();
    } catch (_) {}
  }, 250);
  setInterval(function () {
    try {
      countHidden();
    } catch (_) {}
    try {
      noteBars();
    } catch (_) {}
  }, 2000);
})();
true;
`;
