// Build-time YouTube view count fetcher with caching and safe fallback.
// Uses official YouTube Data API v3 when YOUTUBE_API_KEY is configured (e.g. GitHub Secret),
// otherwise attempts a lightweight public watch-page lookup, and always falls back cleanly
// to the project's known minimum floor so static builds never fail.

const cache = new Map<string, Promise<{ count: number; formatted: string } | null>>();

export function extractYouTubeId(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/))([\w-]{11})/i);
  return m ? m[1] : null;
}

export function formatViewCount(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M+`;
  }
  if (count >= 10_000) {
    return `${Math.floor(count / 1_000)}K+`;
  }
  if (count >= 1_000) {
    return `${(count / 1_000).toFixed(1).replace(/\.0$/, '')}K+`;
  }
  return String(count);
}

async function fetchCountFromApi(videoId: string, apiKey: string): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(apiKey)}`,
      { signal: controller.signal },
    );
    if (!res.ok) return null;
    const json = await res.json();
    const raw = json?.items?.[0]?.statistics?.viewCount;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCountFromWatchPage(videoId: string): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Cookie: 'SOCS=CAI',
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const m = html.match(/"viewCount":"(\d+)"/);
    const parsed = m ? Number(m[1]) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getYouTubeViews(
  youtubeUrl: string,
  minViews?: number,
): Promise<{ count: number; formatted: string } | null> {
  const videoId = extractYouTubeId(youtubeUrl);
  if (!videoId) {
    return Promise.resolve(minViews ? { count: minViews, formatted: formatViewCount(minViews) } : null);
  }

  const key = `${videoId}:${minViews ?? 0}`;
  const existing = cache.get(key);
  if (existing) return existing;

  const task = (async () => {
    const apiKey = (import.meta.env.YOUTUBE_API_KEY as string | undefined)?.trim();
    let liveCount: number | null = null;

    if (apiKey) {
      liveCount = await fetchCountFromApi(videoId, apiKey);
    }
    if (liveCount === null) {
      liveCount = await fetchCountFromWatchPage(videoId);
    }

    const best = Math.max(liveCount ?? 0, minViews ?? 0);
    if (best <= 0) return null;
    return { count: best, formatted: formatViewCount(best) };
  })();

  cache.set(key, task);
  return task;
}
