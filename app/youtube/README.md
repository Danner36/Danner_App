# youtube

The YouTube custom module: mobile YouTube in a WebView with ads and Shorts removed. Added from `+` under Custom modules; its hub tile follows TV Location.

- `shieldInjection.ts` runs at document start on youtube.com hosts. It prunes ad fields from player and feed data (inline page data, `JSON.parse`, fetch and XHR), answers ad and tracking requests with an empty response, mutes and skips any ad the player still shows, hides ad slots, promoted cards, Shorts shelves and the Shorts tab, and sends Shorts links to the watch page. `window.__DANNER_YT_SHIELD__` counts each action.
- `navigation.ts` keeps top-level pages on https YouTube and Google hosts and turns a Shorts address into its watch address.
- `YouTubeScreen.tsx` hosts the page. Android hardware back goes back in the page, then to the hub. The WebView never sets `incognito`, so the Google sign-in TV Location keeps is shared.
- A build with `EXPO_PUBLIC_WEBVIEW_DEBUG=1` lets Chrome DevTools attach; `tests/youtube/run-android.mjs` uses it.
