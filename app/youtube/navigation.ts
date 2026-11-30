// Top-level navigation rules for the YouTube module. Pages stay on https YouTube and Google
// hosts (Google serves sign-in and consent); app links and other sites are dropped.

export const YOUTUBE_HOME = 'https://m.youtube.com/';

const ALLOWED_HOSTS = ['youtube.com', 'google.com', 'gstatic.com', 'youtube-nocookie.com'];

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

export function isAllowedYouTubeUrl(url: string): boolean {
  if (url === 'about:blank') {
    return true;
  }
  const parsed = parse(url);
  if (!parsed || parsed.protocol !== 'https:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

// A Shorts address opens the same video in the normal watch page.
export function shortsWatchUrl(url: string): string | undefined {
  const parsed = parse(url);
  if (!parsed || !isAllowedYouTubeUrl(url)) {
    return undefined;
  }
  const match = /^\/shorts\/([A-Za-z0-9_-]{6,})/.exec(parsed.pathname);
  return match ? `https://${parsed.hostname}/watch?v=${match[1]}` : undefined;
}
