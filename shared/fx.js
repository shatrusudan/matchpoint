// FX rates: Frankfurter (ECB reference rates, free, no key) with a cache and an offline fallback.
// Frankfurter covers ~30 ECB currencies (USD, EUR, GBP, INR, MXN, JPY, SGD, BRL, ...). Not AED/NGN etc.

export const FRANKFURTER_BASE = 'https://api.frankfurter.dev/v1'; // GUESS: verify; older host api.frankfurter.app also worked

// Offline fallback, units of currency per 1 USD.
// GUESS: approximate illustrative values, NOT live data. Used only when the API is unreachable
// and for deterministic demo data. Replace with real cached rates before showing real numbers.
export const FALLBACK_PER_USD = {
  USD: 1, EUR: 0.92, GBP: 0.79, INR: 84.5, MXN: 19.6, JPY: 150, SGD: 1.34, CAD: 1.37, AUD: 1.52,
  BRL: 5.4, CHF: 0.88,
};

export function fallbackRate(from, to) {
  if (from === to) return 1;
  const f = FALLBACK_PER_USD[from], t = FALLBACK_PER_USD[to];
  if (!f || !t) return null;
  return t / f;
}

// Creates a rate service. `cache` is any object with async get(key)/set(key, value)
// (e.g. a Firestore-backed cache in Functions, or a Map wrapper in the browser).
export function createRateService({ cache, fetchImpl = globalThis.fetch, offline = false } = {}) {
  const mem = new Map();
  const key = (from, to, date) => `${from}_${to}_${date}`;

  async function fetchRate(from, to, date) {
    if (from === to) return 1;
    const k = key(from, to, date);
    if (mem.has(k)) return mem.get(k);
    if (cache) {
      const hit = await cache.get(k);
      if (hit) { mem.set(k, hit); return hit; }
    }
    let rate = null;
    if (!offline) {
      try {
        // Frankfurter returns the most recent business-day rate for weekends/holidays.
        const res = await fetchImpl(`${FRANKFURTER_BASE}/${date}?base=${from}&symbols=${to}`);
        if (res.ok) rate = (await res.json())?.rates?.[to] ?? null;
      } catch { /* network down: fall through */ }
    }
    const source = rate ? 'ecb' : 'fallback';
    if (!rate) rate = fallbackRate(from, to);
    if (rate) {
      mem.set(k, rate);
      if (cache && source === 'ecb') await cache.set(k, rate);
    }
    return rate;
  }

  async function prefetch(pairs) {
    await Promise.all(pairs.map((p) => fetchRate(p.from, p.to, p.date)));
  }

  // Synchronous getter for the matcher (call prefetch first).
  function getRate(from, to, date) {
    if (from === to) return 1;
    return mem.get(key(from, to, date)) ?? fallbackRate(from, to);
  }

  return { fetchRate, prefetch, getRate };
}
