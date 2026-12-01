import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  findNodeHandle,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { WebView } from 'react-native-webview';
import type {
  ShouldStartLoadRequest,
  WebViewMessageEvent,
  WebViewNavigation,
} from 'react-native-webview/lib/WebViewTypes';
import {
  addWebViewStartScript,
  releaseWebViewScreen,
  removeWebViewStartScript,
} from '../modules/danner-webview-start-script/src';
import { isAllowedYouTubeUrl, shortsWatchUrl, YOUTUBE_HOME } from './navigation.ts';
import { SHIELD_SOURCE, YOUTUBE_SHIELD } from './shieldInjection.ts';

// A development build can attach Chrome DevTools to this WebView for the harness.
const DEBUGGABLE = process.env.EXPO_PUBLIC_WEBVIEW_DEBUG === '1';
// In that build only, the harness can turn the shield off for a tab to measure what YouTube
// serves without it.
const SHIELD = DEBUGGABLE
  ? `try { if (sessionStorage.getItem('danner-shield-off') === '1') { window.__DANNER_YT_SHIELD__ = { off: true }; } } catch (_) {}\n${YOUTUBE_SHIELD}`
  : YOUTUBE_SHIELD;
const SHIELD_ORIGINS = ['https://youtube.com', 'https://*.youtube.com'];
const BLANK = { html: '<html><body style="background:#0f0f0f"></body></html>' };

export function YouTubeScreen({ onBackToMenu }: { onBackToMenu: () => void }) {
  const webViewRef = useRef<WebView>(null);
  // A plain native view around the WebView; the native module finds the WebView inside it.
  const hostRef = useRef<View>(null);
  const nativeCanGoBack = useRef(false);
  const pageCanGoBack = useRef(false);
  // The placeholder page loaded before YouTube is dropped from the history, so Back on the
  // first YouTube page returns to the hub.
  const clearedPlaceholder = useRef(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);
  // YouTube loads only after the shield is registered as an Android document-start script,
  // so it runs before the page's first script. iPhone injects it at document start already.
  const [ready, setReady] = useState(Platform.OS !== 'android');

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return undefined;
    }
    let cancelled = false;
    let tag: number | null = null;
    setReady(false);
    setVideoPlaying(false);
    clearedPlaceholder.current = false;
    void (async () => {
      try {
        for (let attempt = 0; attempt < 5 && !cancelled; attempt += 1) {
          tag = findNodeHandle(hostRef.current);
          const added =
            tag !== null &&
            (await Promise.race([
              addWebViewStartScript(tag, SHIELD, SHIELD_ORIGINS),
              new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
            ]));
          if (DEBUGGABLE) {
            console.warn(`danner-youtube start script: tag ${tag} added ${added}`);
          }
          if (added) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } catch (error) {
        if (DEBUGGABLE) {
          console.warn(`danner-youtube start script failed: ${String(error)}`);
        }
      } finally {
        if (!cancelled) {
          setReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (tag !== null) {
        void removeWebViewStartScript(tag);
      }
    };
  }, [loadAttempt]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // The page's own history holds its in-page entries, which the native back list skips.
      if (pageCanGoBack.current) {
        webViewRef.current?.injectJavaScript('history.back(); true;');
      } else if (nativeCanGoBack.current) {
        webViewRef.current?.goBack();
      } else {
        onBackToMenu();
      }
      return true;
    });
    return () => subscription.remove();
  }, [onBackToMenu]);

  const onNavigationStateChange = useCallback((state: WebViewNavigation) => {
    if (
      !clearedPlaceholder.current &&
      !state.loading &&
      isAllowedYouTubeUrl(state.url) &&
      state.url !== 'about:blank'
    ) {
      clearedPlaceholder.current = true;
      webViewRef.current?.clearHistory?.();
      nativeCanGoBack.current = false;
      return;
    }
    nativeCanGoBack.current = state.canGoBack;
  }, []);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const message = JSON.parse(event.nativeEvent.data) as {
        canGoBack?: unknown;
        playing?: unknown;
        source?: unknown;
      };
      if (message.source !== SHIELD_SOURCE) {
        return;
      }
      if (typeof message.canGoBack === 'boolean') {
        pageCanGoBack.current = message.canGoBack;
      }
      if (typeof message.playing === 'boolean') {
        if (DEBUGGABLE) {
          console.warn(`danner-youtube playing ${message.playing}`);
        }
        setVideoPlaying(message.playing);
        if (!message.playing && Platform.OS === 'android') {
          const tag = findNodeHandle(hostRef.current);
          if (tag !== null) {
            void releaseWebViewScreen(tag);
          }
        }
      }
    } catch {
      // Messages from the page that are not the shield's are ignored.
    }
  }, []);

  const allowNavigation = useCallback((request: ShouldStartLoadRequest) => {
    const watch = shortsWatchUrl(request.url);
    if (watch) {
      webViewRef.current?.injectJavaScript(
        `window.location.replace(${JSON.stringify(watch)}); true;`,
      );
      return false;
    }
    return isAllowedYouTubeUrl(request.url);
  }, []);

  return (
    <View style={styles.screen}>
      {videoPlaying ? <PlayingKeepAwake /> : null}
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="Return to Danner Apps"
          accessibilityRole="button"
          hitSlop={12}
          onPress={onBackToMenu}
          style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
        >
          <Text style={styles.backText}>‹ Apps</Text>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>
          YouTube
        </Text>
      </View>
      <View collapsable={false} key={loadAttempt} ref={hostRef} style={styles.web}>
        <WebView
          allowsBackForwardNavigationGestures
          allowsFullscreenVideo
          allowsInlineMediaPlayback
          allowsPictureInPictureMediaPlayback
          geolocationEnabled={false}
          injectedJavaScript={SHIELD}
          injectedJavaScriptBeforeContentLoaded={SHIELD}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          mediaPlaybackRequiresUserAction={false}
          onMessage={onMessage}
          onNavigationStateChange={onNavigationStateChange}
          onShouldStartLoadWithRequest={allowNavigation}
          originWhitelist={['*']}
          ref={webViewRef}
          renderError={() => (
            <View style={styles.center}>
              <Text style={styles.errorTitle}>YouTube did not open</Text>
              <Text style={styles.errorText}>Check that this phone is online, then tap Retry.</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => setLoadAttempt((attempt) => attempt + 1)}
                style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
              >
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            </View>
          )}
          renderLoading={() => (
            <View style={styles.center}>
              <ActivityIndicator color="#1F6F55" size="large" />
            </View>
          )}
          setSupportMultipleWindows={false}
          sharedCookiesEnabled
          source={ready ? { uri: YOUTUBE_HOME } : BLANK}
          startInLoadingState
          style={styles.web}
          webviewDebuggingEnabled={DEBUGGABLE}
          {...(Platform.OS === 'android' ? { overScrollMode: 'never' as const } : {})}
        />
      </View>
    </View>
  );
}

// Keeps the screen on while a video plays; browsing YouTube still lets the phone sleep.
function PlayingKeepAwake() {
  useKeepAwake('danner-youtube');
  return null;
}

const styles = StyleSheet.create({
  backButton: {
    justifyContent: 'center',
    minHeight: 36,
    paddingRight: 14,
  },
  backText: {
    color: '#1F6F55',
    fontSize: 16,
    fontWeight: '800',
  },
  center: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    flex: 1,
    justifyContent: 'center',
    padding: 24,
    ...StyleSheet.absoluteFill,
  },
  errorText: {
    color: '#33403A',
    fontSize: 17,
    marginTop: 8,
    textAlign: 'center',
  },
  errorTitle: {
    color: '#16211C',
    fontSize: 22,
    fontWeight: '800',
  },
  header: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderBottomColor: '#D8DEDA',
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    minHeight: 40,
    paddingHorizontal: 12,
  },
  pressed: {
    opacity: 0.6,
  },
  retry: {
    backgroundColor: '#1F6F55',
    borderRadius: 12,
    marginTop: 20,
    minHeight: 52,
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
  screen: {
    backgroundColor: '#FFFFFF',
    flex: 1,
  },
  title: {
    color: '#16211C',
    fontSize: 17,
    fontWeight: '800',
  },
  web: {
    flex: 1,
  },
});
