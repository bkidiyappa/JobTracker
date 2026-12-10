function plausibleYears(value) {
  const years = Number(value);
  return Number.isFinite(years) && years >= 0 && years <= 40 ? years : null;
}

/** Lowest years a listing states, from a range, an "N+", or an "N years" phrase. */
export function statedMinimumYears(text) {
  const source = String(text || "").replace(/,/g, " ");
  const range = source.match(/(?<![A-Za-z\d])(\d+(?:\.\d+)?)\s*(?:-|–|—|\bto\b)\s*(\d+(?:\.\d+)?)(?![A-Za-z\d])/i);
  if (range) {
    const low = plausibleYears(range[1]);
    const high = plausibleYears(range[2]);
    if (low != null && high != null && high >= low) return low;
  }
  const atLeast = source.match(/(?<![A-Za-z\d])(\d+(?:\.\d+)?)\s*\+/);
  const atLeastYears = atLeast ? plausibleYears(atLeast[1]) : null;
  if (atLeastYears != null) return atLeastYears;
  const years = source.match(/(?<![A-Za-z\d])(\d+(?:\.\d+)?)\s*(?:years|yrs|yr)\b/i);
  return years ? plausibleYears(years[1]) : null;
}

/**
 * Keep a job when experience_range is empty/unspecified.
 * When a range is present, keep only if its minimum is above `minimum`.
 * Zero turns the filter off.
 */
export function meetsMinExperience(job, minimum) {
  const floor = Number(minimum) || 0;
  if (floor <= 0) return true;
  const range = String(job?.experience_range || "").trim();
  if (!range) return true;
  const years = statedMinimumYears(range);
  if (years == null) return true;
  return years > floor;
}
