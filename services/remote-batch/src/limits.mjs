/**
 * Daily publishing limits, per brand and per platform, in UTC.
 *
 * A slot is reserved before the platform call and released only when the call
 * is proven not to have created a post. A reservation that is followed by an
 * unknown outcome stays counted, so a retry cannot exceed the limit.
 */

export const DEFAULT_LIMITS = Object.freeze({
  perPlatformPerDay: 1,
  totalPerDay: 5,
  maxAttempts: 3,
});

export function dayKey(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw new Error("dayKey requires a valid date.");
  return value.toISOString().slice(0, 10);
}

function counterFor(counters, brandId, platform, day) {
  const scoped = counters?.[day] ?? {};
  const brand = scoped[brandId] ?? {};
  return {
    total: Number(scoped.__total) || 0,
    platform: Number(brand[platform]) || 0,
    brand,
    day,
  };
}

export function checkLimit({ counters = {}, brandId, platform, day, limits = {} }) {
  const resolved = { ...DEFAULT_LIMITS, ...limits };
  const current = counterFor(counters, brandId, platform, day);

  const reasons = [];
  if (current.platform >= resolved.perPlatformPerDay) {
    reasons.push(`${brandId}/${platform} already has ${current.platform} publication(s) today (limit ${resolved.perPlatformPerDay}).`);
  }
  if (current.total >= resolved.totalPerDay) {
    reasons.push(`The brand ${brandId} already has ${current.total} publication(s) today (limit ${resolved.totalPerDay}).`);
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    current: { platform: current.platform, total: current.total },
    limits: resolved,
  };
}

/** Returns a new counters object. The input is never mutated. */
export function reserve({ counters = {}, brandId, platform, day, publicationId }) {
  const next = structuredClone(counters);
  next[day] ??= {};
  next[day][brandId] ??= {};
  next[day][brandId][platform] = (Number(next[day][brandId][platform]) || 0) + 1;
  next[day].__total = (Number(next[day].__total) || 0) + 1;
  const reservations = (next[day].__reservations ??= {});
  reservations[publicationId] = { brandId, platform, at: new Date().toISOString(), state: "reserved" };
  return next;
}

/** Mark a reservation as a real post, failed, or unknown. Unknown stays counted. */
export function settle({ counters = {}, day, publicationId, state }) {
  const next = structuredClone(counters);
  const reservation = next[day]?.__reservations?.[publicationId];
  if (!reservation) return next;
  reservation.state = state;
  reservation.settledAt = new Date().toISOString();
  return next;
}

/** A failed call that provably created no post gives its slot back. */
export function release({ counters = {}, brandId, platform, day, publicationId }) {
  const next = structuredClone(counters);
  const scope = next[day]?.[brandId];
  if (!scope) return next;
  scope[platform] = Math.max(0, (Number(scope[platform]) || 0) - 1);
  next[day].__total = Math.max(0, (Number(next[day].__total) || 0) - 1);
  if (next[day].__reservations?.[publicationId]) {
    next[day].__reservations[publicationId].state = "released";
  }
  return next;
}

export function summarizeDay({ counters = {}, day, brandId = null }) {
  const scoped = counters?.[day] ?? {};
  if (brandId) return { day, brandId, platforms: scoped[brandId] ?? {}, total: Number(scoped.__total) || 0 };
  return { day, brands: Object.keys(scoped).filter((key) => key !== "__total" && key !== "__reservations"), total: Number(scoped.__total) || 0 };
}
