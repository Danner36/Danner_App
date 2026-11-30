# youtube

The YouTube custom module: mobile YouTube in a WebView with ads and Shorts removed. Added from `+` under Custom modules; its hub tile follows TV Location.

- `shieldInjection.ts` runs at document start on youtube.com hosts. It prunes ad fields from player and feed data (inline page data, `JSON.parse`, fetch and XHR), answers ad and tracking requests with an empty response, mutes and skips any ad the player still shows, hides ad slots, promoted cards, channel posts, the Playables games shelf, Shorts shelves and the Shorts tab, and sends Shorts links to the watch page. It also drops the page's own safe-area padding, because the app already keeps the WebView clear of the system bars while Android still reports their size to the page. `window.__DANNER_YT_SHIELD__` counts each action.
- `navigation.ts` keeps top-level pages on https YouTube and Google hosts and turns a Shorts address into its watch address.
- `YouTubeScreen.tsx` hosts the page. On Android it registers the script through `modules/danner-webview-start-script/` before YouTube loads, so it runs before the page's first script; react-native-webview's own injection runs from `onPageStarted`, which can be later. Until then the WebView holds a blank placeholder, which is cleared from its history once YouTube loads. Android hardware back goes back in the page, then to the hub. The WebView never sets `incognito`, so the Google sign-in TV Location keeps is shared.
- A build with `EXPO_PUBLIC_WEBVIEW_DEBUG=1` lets Chrome DevTools attach; `tests/youtube/run-android.mjs` uses it.
