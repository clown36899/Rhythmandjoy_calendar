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
    return startMs < rangeEndMs && (safeEndMs > startMs
      ? safeEndMs > rangeStartMs : startMs >= rangeStartMs);
  }

  async function fetchCache(url = DATA_URL) {
    const controller = typeof AbortController === 'undefined' ? null : new AbortController();
    const timeout = controller && setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        signal: controller?.signal,
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error(`Calendar request failed: ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data?.events)) throw new Error('Invalid calendar response');
      return data;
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

    const pages = new Map();
    const failedMonths = new Set();
    let indexFailed = false;

    function reportStatus() {
      options.onStatus?.(indexFailed || failedMonths.size > 0);
    }

    function loadMonth(data, month) {
      if (failedMonths.has(month)) return Promise.resolve([]);
      const version = data.history[month];
      const cached = pages.get(month);
      if (cached?.version === version) return cached.promise;
      const url = DATA_URL.replace('events.json', `history-${month}.json?v=${version}`);
      const promise = fetchCache(url).then(page => {
        // A new monthly file may already be live while the old index is open.
        return page.events.filter(event => event.start.slice(0, 7) === month &&
          (!data.coverageStart || event.start.slice(0, 10) < data.coverageStart));
      }).catch(error => {
        if (pages.get(month)?.promise === promise) {
          pages.delete(month);
          failedMonths.add(month);
          reportStatus();
          console.warn('월별 예약 조회 실패', month, error);
        }
        return [];
      });
      pages.set(month, { version, promise, coverage: data.coverageStart });
      return promise;
    }

    function cacheStamp(data) {
      return data?.contentHash || data?.generatedAtMs || data?.generatedAt || data?.version || null;
    }

    async function refresh(options = {}) {
      const reason = options.reason || '서버 캐시 갱신';
      if (refreshPromise) return refreshPromise;

      refreshPromise = (async () => {
        const prevStamp = cacheStamp(cachedData);
        const nextData = await fetchCache().catch(error => {
          indexFailed = true;
          reportStatus();
          throw error;
        });
        const recovering = indexFailed || failedMonths.size > 0;
        indexFailed = false;
        const nextStamp = cacheStamp(nextData);
        const historyChanged = cachedData?.coverageStart !== nextData.coverageStart ||
          JSON.stringify(cachedData?.history) !== JSON.stringify(nextData.history);
        cachedData = nextData;

        for (const [month, page] of pages) {
          if (nextData.history?.[month] !== page.version || page.coverage !== nextData.coverageStart) pages.delete(month);
        }
        const retry = [...failedMonths];
        failedMonths.clear();
        await Promise.all(retry.filter(month => nextData.history?.[month])
          .map(month => loadMonth(nextData, month)));
        reportStatus();
        const changed = prevStamp !== nextStamp || historyChanged ? 1 : 0;
        if (recovering || (changed > 0 && prevStamp !== null)) {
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
      const history = await Promise.all(months.map(month => loadMonth(data, month)));
      if (data !== cachedData && (cacheStamp(data) !== cacheStamp(cachedData) ||
          data.coverageStart !== cachedData.coverageStart ||
          JSON.stringify(data.history) !== JSON.stringify(cachedData.history))) {
        return loadEvents(fetchInfo);
      }
      return history.flat().concat(data.events)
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
