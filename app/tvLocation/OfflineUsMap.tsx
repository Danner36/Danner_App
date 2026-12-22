import { Asset } from 'expo-asset';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { reopensByItself } from '../webPage/recovery.ts';

type MapDestination = {
  label: string;
  latitude: number;
  longitude: number;
};

const OFFLINE_MAP_ASSET = require('../assets/offline-us-map.html') as number;


export function OfflineUsMap({
  destination,
  onChange,
}: {
  destination?: MapDestination;
  onChange: (destination: MapDestination) => void;
}) {
  const [assetUri, setAssetUri] = useState<string>();
  const [loadError, setLoadError] = useState(false);
  const [ready, setReady] = useState(false);
  const selected = useRef<MapDestination | undefined>(undefined);
  const reopenedAt = useRef<number | undefined>(undefined);
  const [reopened, setReopened] = useState<{ count: number; start?: MapDestination }>({
    count: 0,
  });

  useEffect(() => {
    let active = true;
    void Asset.loadAsync(OFFLINE_MAP_ASSET)
      .then(([asset]) => {
        if (active) {
          setAssetUri(asset.localUri ?? asset.uri);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (active) {
          setLoadError(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // The phone can end the map page's process and leave the view blank. The map opens again on the
  // point picked so far.
  const onProcessGone = () => {
    const now = Date.now();
    if (!reopensByItself(reopenedAt.current, now)) {
      setLoadError(true);
      return;
    }
    reopenedAt.current = now;
    setReady(false);
    setReopened(({ count }) => ({ count: count + 1, start: selected.current }));
  };

  const start = reopened.start ?? destination;
  const startLabel = start?.label;
  const startLatitude = start?.latitude;
  const startLongitude = start?.longitude;

  const startPayload = useMemo(
    () =>
      startLabel !== undefined &&
      startLatitude !== undefined &&
      startLongitude !== undefined
        ? {
            label: startLabel,
            latitude: startLatitude,
            longitude: startLongitude,
          }
        : undefined,
    [startLabel, startLatitude, startLongitude],
  );

  // With no saved point the page gets no hash and no start injection and opens on the
  // contiguous U.S. with nothing selected.
  const source = useMemo(
    () => {
      if (!assetUri) {
        return undefined;
      }
      if (!startPayload) {
        return { uri: assetUri };
      }
      const query = new URLSearchParams({
        label: startPayload.label,
        latitude: String(startPayload.latitude),
        longitude: String(startPayload.longitude),
      });
      return { uri: `${assetUri}#${query.toString()}` };
    },
    [assetUri, startPayload],
  );

  const beforeContentScript = useMemo(
    () =>
      startPayload
        ? `window.__DANNER_MAP_START=${JSON.stringify(startPayload)};true;`
        : undefined,
    [startPayload],
  );

  const afterLoadScript = useMemo(
    () =>
      startPayload
        ? `if(typeof window.__dannerApplyStart==='function'){window.__dannerApplyStart(${JSON.stringify(startPayload.latitude)},${JSON.stringify(startPayload.longitude)},${JSON.stringify(startPayload.label)});}true;`
        : undefined,
    [startPayload],
  );

  useEffect(() => {
    setReady(false);
  }, [source]);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const payload = JSON.parse(event.nativeEvent.data) as {
          event?: unknown;
          label?: unknown;
          latitude?: unknown;
          longitude?: unknown;
          source?: unknown;
        };
        if (
          payload.source !== 'danner-offline-map'
        ) {
          return;
        }
        if (payload.event === 'ready') {
          setReady(true);
          return;
        }
        if (
          payload.event !== 'selected' ||
          typeof payload.label !== 'string' ||
          !payload.label.trim() ||
          typeof payload.latitude !== 'number' ||
          !Number.isFinite(payload.latitude) ||
          typeof payload.longitude !== 'number' ||
          !Number.isFinite(payload.longitude)
        ) {
          return;
        }
        selected.current = {
          label: payload.label.trim(),
          latitude: payload.latitude,
          longitude: payload.longitude,
        };
        onChange(selected.current);
      } catch {
        // Ignore messages that were not produced by the bundled map.
      }
    },
    [onChange],
  );

  if (loadError) {
    return (
      <View style={styles.loadingPanel}>
        <Text style={styles.loadingTitle}>The offline map could not open.</Text>
        <Text style={styles.loadingText}>Close the map and try again.</Text>
      </View>
    );
  }

  if (!source) {
    return (
      <View style={styles.loadingPanel}>
        <ActivityIndicator color="#1F6F55" size="large" />
        <Text style={styles.loadingTitle}>Opening the offline map...</Text>
      </View>
    );
  }

  return (
    <View style={styles.mapContainer}>
      <WebView
        allowFileAccess
        allowingReadAccessToURL={assetUri}
        automaticallyAdjustContentInsets={false}
        bounces={false}
        injectedJavaScript={afterLoadScript}
        injectedJavaScriptBeforeContentLoaded={beforeContentScript}
        javaScriptEnabled
        key={reopened.count}
        onContentProcessDidTerminate={onProcessGone}
        onMessage={onMessage}
        onRenderProcessGone={onProcessGone}
        originWhitelist={['*']}
        overScrollMode="never"
        scrollEnabled={false}
        setSupportMultipleWindows={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        source={source}
        style={styles.map}
      />
      {!ready ? (
        <View pointerEvents="none" style={styles.loadingOverlay}>
          <ActivityIndicator color="#1F6F55" size="large" />
          <Text style={styles.loadingTitle}>Opening the offline map...</Text>
          <Text style={styles.loadingText}>Cities and major roads are stored in the app.</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  map: {
    backgroundColor: '#DCECF2',
    flex: 1,
  },
  mapContainer: {
    backgroundColor: '#DCECF2',
    flex: 1,
  },
  loadingOverlay: {
    alignItems: 'center',
    backgroundColor: '#E7F0F3',
    bottom: 0,
    justifyContent: 'center',
    left: 0,
    padding: 28,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  loadingPanel: {
    alignItems: 'center',
    backgroundColor: '#E7F0F3',
    flex: 1,
    justifyContent: 'center',
    padding: 28,
  },
  loadingText: {
    color: '#526068',
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
    textAlign: 'center',
  },
  loadingTitle: {
    color: '#15354A',
    fontSize: 18,
    fontWeight: '800',
    marginTop: 14,
    textAlign: 'center',
  },
});
