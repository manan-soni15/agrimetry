// Historical replay uses monthly weather with optional daily heat and dry-spell checks.
// Ratings are heuristic sensitivity screens, not yield predictions.

import { CROP_BY_ID } from "../rotation/crops.js";
import { effectiveSeasonRain, FULL_WATER_COVERAGE, IRRIGATION_MM, PRE_SEASON_RAIN_SHARE, seasonTemperatureFit } from "../rotation/physiology.js";

export const FAVOURABLE = 0.75;
export const UNFAVOURABLE = 0.5;
export const RATINGS = ["Unfavourable", "Marginal", "Favourable"];
export const LONG_DRY_SPELL_DAYS = 15;
export const DRY_DAY_MM = 1;
// Daytime maximum above which this crop is likely to suffer heat stress (rule of thumb: 8°C above the top of its optimum).
export const heatThresholdFor = (crop) => Math.min(42, Math.max(30, crop.tempOpt[1] + 8));
export const SCENARIO_PRESETS = [
  { key: "baseline", label: "History as observed", rainPct: 0, tempDelta: 0 },
  { key: "drier", label: "20% less rain", rainPct: -20, tempDelta: 0 },
  { key: "warmer", label: "2°C warmer", rainPct: 0, tempDelta: 2 },
  { key: "late", label: "Wet season 14 days late", delayDays: 14 },
  { key: "restricted", label: "Half the irrigation", irrigationFactor: 0.5 },
  { key: "hotDry", label: "Warmer and drier (+2°C, −20% rain)", rainPct: -20, tempDelta: 2 },
];

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const clamp = (value, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, value));
const finite = (value) => Number.isFinite(value) && value > -900;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// parameter: { T2M, T2M_MAX, PRECTOTCORR, GWETROOT } keyed YYYYMM (monthly means; rain in mm/day).
export function buildSeries(parameter, startYear, endYear, daily = null) {
  const days = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
  const months = [];
  for (let year = startYear; year <= endYear; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      const key = `${year}${String(month).padStart(2, "0")}`;
      const t = parameter?.T2M?.[key];
      const r = parameter?.PRECTOTCORR?.[key];
      const w = parameter?.GWETROOT?.[key];
      months.push({
        year, month,
        temp: finite(t) ? t : null,
        rain: finite(r) && r >= 0 ? r * days(year, month) : null,
        wet: finite(w) && w >= 0 && w <= 1 ? w : null,
      });
    }
  }
  // Calendar-month normals for wetness anomalies.
  const wetNormal = Array.from({ length: 12 }, (_, m) => mean(months.filter((x) => x.month === m + 1 && x.wet !== null).map((x) => x.wet)));
  const clean = daily && (daily.tmax?.length || daily.rain?.length) ? {
    startYear: daily.startYear ?? startYear,
    tmax: (daily.tmax || []).map(v => finite(v) ? v : null),
    rain: (daily.rain || []).map(v => finite(v) && v >= 0 ? v : null),
  } : null;
  const coverage = { heatDays: clean?.tmax.filter(finite).length || 0, rainDays: clean?.rain.filter(finite).length || 0 };
  // Wettest rolling quarter as a local proxy for the start of seasonal rains.
  const rainMeans = wetNormal.map((_,i) => mean(months.filter(m => m.month === i+1 && m.rain !== null).map(m => m.rain)) ?? 0);
  const quarters = rainMeans.map((v,i) => v+rainMeans[(i+1)%12]+rainMeans[(i+2)%12]);
  const onset = quarters.indexOf(Math.max(...quarters));
  return { startYear, endYear, months, wetNormal, coverage, onset, daily: coverage.heatDays || coverage.rainDays ? clean : null };
}

// Day-by-day extremes inside a crop season: hot days and the longest dry spell.
// daily: { startYear, tmax: [], rain: [] } aligned from 1 January of startYear.
export function seasonExtremes(daily, crop, sowMonth, year) {
  if (!daily) return null;
  const dayIndex = (y, m, d) => Math.round((Date.UTC(y, m, d) - Date.UTC(daily.startYear, 0, 1)) / 86400000);
  const startDay = dayIndex(year, sowMonth, 1);
  const endDay = dayIndex(year, sowMonth + crop.months, 1); // exclusive; Date.UTC rolls into the next year
  if (startDay < 0) return null;
  const threshold = heatThresholdFor(crop);
  let hotDays = 0, tempCount = 0, rainCount = 0, run = 0, longest = 0, seasonRain = 0;
  // Include planting and end-of-season drought. Missing days break runs.
  for (let i = startDay; i < endDay; i++) {
    const t = daily.tmax?.[i], rain = daily.rain?.[i];
    if (finite(t)) { tempCount++; if (t >= threshold) hotDays++; }
    if (!finite(rain) || rain < 0) { run = 0; continue; }
    rainCount++;
    seasonRain += rain;
    run = rain < DRY_DAY_MM ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const days = endDay - startDay;
  const hasHeat = tempCount >= days * 0.8, hasRain = rainCount >= days * 0.8;
  if (!hasHeat && !hasRain) return null;
  return {
    heatThreshold: threshold, days, tempCount, rainCount,
    hotDays: hasHeat ? hotDays : null,
    longestDrySpell: hasRain ? longest : null,
    seasonRain: hasRain ? seasonRain : null,
    longDrySpell: hasRain ? longest >= LONG_DRY_SPELL_DAYS : null,
  };
}

// Delay wet-season onset by removing the first D days of that month's rain.
// Later rain stays in place. With partial daily data use a proportional estimate.
export function applyScenario(series, { rainPct = 0, tempDelta = 0, delayDays = 0, irrigationFactor = 1 } = {}) {
  if (!rainPct && !tempDelta && !delayDays && irrigationFactor === 1) return series;
  const factor = Math.max(0, 1 + rainPct / 100);
  const daily = series.daily ? {
    ...series.daily,
    tmax: series.daily.tmax.map(t => t === null ? null : t + tempDelta),
    rain: series.daily.rain.map(r => r === null ? null : r * factor),
  } : null;
  const months = series.months.map(m => {
    let rain = m.rain === null ? null : m.rain * factor;
    if (rain !== null && delayDays && m.month === series.onset + 1) {
      const days = new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
      const delay = Math.min(days, delayDays);
      let lost = delay / days;
      if (daily) {
        const first = (Date.UTC(m.year, m.month-1,1)-Date.UTC(daily.startYear,0,1))/86400000;
        const values = first >= 0 ? daily.rain.slice(first,first+days) : [];
        const total = values.reduce((a,b) => a+(b ?? 0),0);
        if (values.length === days && values.every(finite) && total > 0) {
          lost = values.slice(0,delay).reduce((a,b) => a+b,0) / total;
        }
        for (let day=first;day<first+delay;day++) if (finite(daily.rain[day])) daily.rain[day]=0;
      }
      rain *= 1-lost;
    }
    return { ...m, temp: m.temp === null ? null : m.temp + tempDelta, rain };
  });
  return { ...series, daily, months, irrigationFactor };
}

// Outcome of one crop season that starts in calendar month `sowMonth` (0-11) of `year`.
export function seasonOutcome(crop, sowMonth, year, series, irrigationLevel = "rainfed") {
  const base = (year - series.startYear) * 12 + sowMonth;
  const window = Array.from({ length: crop.months }, (_, k) => series.months[base + k]);
  const before = [1, 2].map((k) => series.months[base - k]);
  if (window.some((m) => !m || m.temp === null || m.rain === null)) return null; // season runs past the data
  const havePre = before.every((m) => m && m.rain !== null);
  const tempFit = seasonTemperatureFit(crop, window.map((m) => m.temp));
  const rain = window.reduce((sum, m) => sum + m.rain, 0);
  const effectiveRain = effectiveSeasonRain(crop, window.map((m) => ({ temp: m.temp, rain: m.rain })));
  const stored = havePre ? PRE_SEASON_RAIN_SHARE * (before[0].rain + before[1].rain) : null;
  const need = (crop.waterMm[0] + crop.waterMm[1]) / 2;
  const irrigation = (IRRIGATION_MM[irrigationLevel] ?? 0) * (series.irrigationFactor ?? 1);
  if (!havePre) return null;
  const storedUsed = stored;
  const supply = effectiveRain + storedUsed + irrigation;
  const coverage = supply / need;
  const waterFit = clamp(supply / (need * FULL_WATER_COVERAGE));
  const baseFit = Math.sqrt(tempFit * waterFit);
  const extremes = seasonExtremes(series.daily, crop, sowMonth, year);
  // Explicit sensitivity penalties, not calibrated loss estimates.
  const heatPenalty = extremes?.hotDays >= 5 ? Math.min(0.35, 0.05 + 0.6 * extremes.hotDays / extremes.tempCount) : 0;
  const dryPenalty = extremes?.longDrySpell
    ? Math.min(0.2, 0.05 + (extremes.longestDrySpell - LONG_DRY_SPELL_DAYS) * 0.005) * clamp(1 - irrigation / need)
    : 0;
  const fit = clamp(baseFit * (1 - heatPenalty - dryPenalty));

  const wetValues = window.map((m) => m.wet).filter((v) => v !== null);
  const wetness = wetValues.length ? mean(wetValues) : null;
  const wetNormals = window.map((m) => series.wetNormal[m.month - 1]).filter((v) => v !== null);
  const wetnessNormal = wetNormals.length ? mean(wetNormals) : null;

  const hotMonths = window.filter((m) => m.temp > crop.tempOpt[1] + 2).length;
  // For a winter-hardy crop only months colder than it can survive count as cold damage; dormancy is normal.
  const coldLimit = crop.dormantMin !== undefined ? crop.dormantMin : crop.tempOpt[0] - 2;
  const coldMonths = window.filter((m) => m.temp < coldLimit).length;
  const rating = fit >= FAVOURABLE ? 2 : fit >= UNFAVOURABLE ? 1 : 0;
  const causes = [];
  if (waterFit < 0.7) causes.push(`available water covered only ${Math.round(clamp(coverage, 0, 9) * 100)}% of the ~${Math.round(need)} mm need`);
  if (tempFit < 0.7) causes.push(hotMonths >= coldMonths ? `${hotMonths || "several"} month(s) hotter than comfortable` : `${coldMonths} month(s) colder than comfortable`);

  const last = window[window.length - 1];
  if (extremes && extremes.hotDays >= 5) causes.push(`${extremes.hotDays} days at or above ${extremes.heatThreshold}°C`);
  if (extremes?.longDrySpell) causes.push(`a dry spell of ${extremes.longestDrySpell} days during the growing season`);
  return {
    extremes, baseFit, heatPenalty, dryPenalty, irrigationMm: irrigation,
    year,
    sowMonth,
    label: `${MONTHS[sowMonth]} ${year} – ${MONTHS[last.month - 1]} ${last.year}`,
    tempFit, waterFit, fit, rating,
    rating_label: RATINGS[rating],
    rainMm: rain,
    supplyMm: supply,
    needMm: need,
    coverage,
    tempMean: mean(window.map((m) => m.temp)),
    wetness,
    wetnessNormal,
    wetnessAnomaly: wetness !== null && wetnessNormal !== null ? wetness - wetnessNormal : null,
    hotMonths,
    coldMonths,
    limiter: heatPenalty && heatPenalty >= dryPenalty ? "heat" : dryPenalty ? "dry spell" : causes.length ? (waterFit <= tempFit ? "water" : hotMonths >= coldMonths ? "heat" : "cold") : null,
    causes,
  };
}

// Replays every crop of a rotation over all years. `schedule` comes from
// evaluateRotation(): [{ cropId, sowIndex }].
export function replayRotation(schedule, series, irrigationLevel) {
  const crops = [];
  for (const slot of schedule) {
    if (slot.sowIndex === null || slot.sowIndex === undefined) continue;
    const crop = CROP_BY_ID[slot.cropId];
    if (!crop) continue;
    const seasons = [];
    for (let year = series.startYear; year <= series.endYear; year += 1) {
      const outcome = seasonOutcome(crop, slot.sowIndex, year, series, irrigationLevel);
      if (outcome) seasons.push(outcome);
    }
    crops.push({ cropId: crop.id, name: crop.name, sowMonth: slot.sowIndex, seasons });
  }
  const all = crops.flatMap((c) => c.seasons);
  const unfavourable = all.filter((s) => s.rating === 0);
  const byYear = new Map();
  for (const crop of crops) for (const s of crop.seasons) {
    if (!byYear.has(s.year)) byYear.set(s.year, []);
    byYear.get(s.year).push({ crop: crop.name, ...s });
  }
  const badYears = [...byYear.entries()].filter(([,list]) => list.length === crops.length)
    .filter(([, list]) => list.filter((s) => s.rating === 0).length >= Math.max(1, Math.ceil(crops.length / 2)))
    .map(([year]) => year)
    .sort();
  const perCrop = crops.map((c) => ({
    cropId: c.cropId, name: c.name,
    meanFit: mean(c.seasons.map((s) => s.fit)),
    unfavourableShare: c.seasons.length ? c.seasons.filter((s) => s.rating === 0).length / c.seasons.length : null,
    favourableShare: c.seasons.length ? c.seasons.filter((s) => s.rating === 2).length / c.seasons.length : null,
    seasons: c.seasons.length,
  }));
  const worst = [...perCrop].sort((a, b) => (b.unfavourableShare ?? 0) - (a.unfavourableShare ?? 0))[0] || null;
  const fits = all.map((s) => s.fit).sort((a, b) => a - b);
  return {
    crops,
    summary: {
      seasonsAnalysed: all.length,
      meanFit: mean(all.map((s) => s.fit)),
      worstDecileFit: fits.length ? fits[Math.floor((fits.length - 1) * 0.1)] : null,
      unfavourableShare: all.length ? unfavourable.length / all.length : null,
      favourableShare: all.length ? all.filter((s) => s.rating === 2).length / all.length : null,
      notFavourableShare: all.length ? all.filter((s) => s.rating < 2).length / all.length : null,
      badYears,
      worstCrop: worst && worst.unfavourableShare > 0 ? worst : null,
      perCrop,
    },
  };
}

// Annual rainfall / temperature with a linear trend (per decade), complete years only.
export function climateTrends(series) {
  const years = [];
  for (let year = series.startYear; year <= series.endYear; year += 1) {
    const rows = series.months.filter((m) => m.year === year);
    if (rows.length !== 12 || rows.some((m) => m.temp === null || m.rain === null)) continue;
    years.push({ year, rain: rows.reduce((s, m) => s + m.rain, 0), temp: mean(rows.map((m) => m.temp)) });
  }
  const slope = (key) => {
    if (years.length < 8) return null;
    const mx = mean(years.map((y) => y.year));
    const my = mean(years.map((y) => y[key]));
    const num = years.reduce((s, y) => s + (y.year - mx) * (y[key] - my), 0);
    const den = years.reduce((s, y) => s + (y.year - mx) ** 2, 0);
    return den ? (num / den) * 10 : null;
  };
  return { years, rainPerDecade: slope("rain"), tempPerDecade: slope("temp"), meanRain: mean(years.map((y) => y.rain)), meanTemp: mean(years.map((y) => y.temp)) };
}

// Unfavourable-season share and mean fit for every rotation under every scenario.
export function scenarioMatrix(rotations, series, irrigationLevel, presets = SCENARIO_PRESETS) {
  return rotations.map((rotation) => ({
    label: rotation.label,
    cells: presets.map((preset) => {
      const replay = replayRotation(rotation.schedule, applyScenario(series, preset), irrigationLevel);
      return { key: preset.key, meanFit: replay.summary.meanFit, unfavourableShare: replay.summary.unfavourableShare, notFavourableShare: replay.summary.notFavourableShare, badYears: replay.summary.badYears.length };
    }),
  }));
}
