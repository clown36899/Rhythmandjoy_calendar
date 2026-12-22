(() => {
  const DATA_URL = '/calendar_set/calendar_v10/data/events.json';
  const REQUEST_TIMEOUT_MS = 8000;

  function toMs(value) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }

  function overlapsRange(event, rangeStartMs, rangeEndMs) {
    const startMs = toMs(event.start);
    const endMs = toMs(event.end) ?? startMs;
    if (startMs === null) return false;
    const safeEndMs = endMs === null ? startMs : endMs;
    return startMs <= rangeEndMs && safeEndMs >= rangeStartMs;
  }

  async function fetchWithTimeout(url) {
    if (typeof AbortController === 'undefined') {
      return fetch(url, {
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  function create(options = {}) {
    const onSyncComplete = typeof options.onSyncComplete === 'function'
      ? options.onSyncComplete
      : () => {};

    let cachedData = null;
    let refreshPromise = null;

    async function fetchCache(url = DATA_URL) {
      const response = await fetchWithTimeout(url);
      if (!response.ok) {
        const error = new Error(`Server calendar cache request failed: ${response.status}`);
        error.status = response.status;
        throw error;
      }

      const data = await response.json();
      data.events = Array.isArray(data.events) ? data.events : [];
      return data;
    }

    function cacheStamp(data) {
      return data?.contentHash || data?.generatedAtMs || data?.generatedAt || data?.version || null;
    }

    async function refresh(options = {}) {
      const reason = options.reason || '서버 캐시 갱신';
      if (refreshPromise) return refreshPromise;

      refreshPromise = (async () => {
        const prevStamp = cacheStamp(cachedData);
        const nextData = await fetchCache();
        const nextStamp = cacheStamp(nextData);
        const historyChanged = JSON.stringify(cachedData?.history) !== JSON.stringify(nextData.history);
        cachedData = nextData;

        const changed = prevStamp !== nextStamp || historyChanged ? 1 : 0;
        if (changed > 0 && prevStamp !== null) {
          onSyncComplete({ reason });
        }
        return { changed, failed: 0, source: 'server-cache' };
      })().finally(() => {
        refreshPromise = null;
      });

      return refreshPromise;
    }

    async function ensureCache() {
      if (cachedData) return cachedData;
      await refresh({ reason: '서버 캐시 초기 로드', force: true });
      return cachedData;
    }

    async function loadEvents(fetchInfo) {
      const data = await ensureCache();
      const rangeStartMs = toMs(fetchInfo.start) ?? 0;
      const rangeEndMs = toMs(fetchInfo.end) ?? Date.now();

      // Include the preceding day for bookings crossing midnight in Korea.
      const first = new Date(rangeStartMs - 15 * 3600000).toISOString().slice(0, 7);
      const last = new Date(rangeEndMs + 9 * 3600000 - 1).toISOString().slice(0, 7);
      const months = Object.keys(data.history || {}).filter(month => month >= first && month <= last);
      const pages = await Promise.all(months.map(month =>
        fetchCache(DATA_URL.replace('events.json', `history-${month}.json?v=${data.history[month]}`))
      ));
      return pages.flatMap(page => page.events).concat(data.events)
        .filter(event => overlapsRange(event, rangeStartMs, rangeEndMs));
    }

    async function hasUsableCache() {
      await ensureCache();
      return !!cachedData;
    }

    return {
      hasUsableCache,
      loadEvents,
      refresh,
      syncAllRooms: refresh,
      readEventsInRange: (start, end) => loadEvents({ start, end })
    };
  }

  window.RhythmjoyServerCalendarSync = { create };
})();
