// The planner and chronological replay share these screening assumptions.
const mean = values => values.reduce((a,b) => a+b,0) / values.length;
export const IRRIGATION_MM = { rainfed: 0, limited: 200, good: 600 };
export const MIN_CLIMATE_FIT = 0.35;
export const MIN_TEMP_FIT = 0.6;
export const RAIN_EFFICIENCY = 0.8; // share of in-season rain that is useful to the crop
export const PRE_SEASON_RAIN_SHARE = 0.3; // share of the previous two months' rain stored in the soil
export const FULL_WATER_COVERAGE = 0.85;
export function monthTempScore(temp, crop) {
  const [oLo, oHi] = crop.tempOpt;
  const [tLo, tHi] = crop.tempTol;
  if (temp >= oLo && temp <= oHi) return 1;
  if (temp < tLo || temp > tHi) return 0;
  if (temp < oLo) return 0.2 + 0.8 * ((temp - tLo) / (oLo - tLo));
  return 0.2 + 0.8 * ((tHi - temp) / (tHi - oHi));
}

const VERNALISATION_MAX = 10; // a winter crop needs at least one month this cold (rough vernalisation proxy), °C
const DORMANCY_SCORE = 0.8; // a hardy crop that is alive but not growing
const DORMANT_RAIN_EFFICIENCY = 0.5; // winter rain and snowmelt help less than growing-season rain

// Temperature fit over a season. Most crops are scored month by month. Winter-hardy crops
// (dormantMin set) are dormant below their growth threshold: they fail only if a month is
// colder than they can survive or too little of the season is warm enough to grow.
export function seasonTemperatureFit(crop, temps) {
  if (crop.dormantMin === undefined) {
    const scores = temps.map((t) => monthTempScore(t, crop));
    return 0.6 * mean(scores) + 0.4 * Math.min(...scores);
  }
  const growth = temps.filter((t) => t >= crop.tempTol[0]);
  const dormant = temps.filter((t) => t < crop.tempTol[0]);
  if (dormant.some((t) => t < crop.dormantMin)) return 0; // would not survive the winter
  if (Math.min(...temps) > VERNALISATION_MAX) return 0.1; // no cold spell, so a winter crop would not mature
  if (growth.length < Math.max(3, Math.ceil(crop.months * 0.4))) return 0.1; // too little growing time
  const growthScores = growth.map((t) => monthTempScore(t, crop));
  const all = [...growthScores, ...dormant.map(() => DORMANCY_SCORE)];
  return 0.6 * mean(all) + 0.4 * Math.min(...growthScores);
}

// Usable rain over a season: dormant months of a winter-hardy crop count at a lower efficiency.
export function effectiveSeasonRain(crop, months) {
  return months.reduce((sum, m) => {
    const dormant = crop.dormantMin !== undefined && m.temp < crop.tempTol[0];
    return sum + m.rain * (dormant ? DORMANT_RAIN_EFFICIENCY : RAIN_EFFICIENCY);
  }, 0);
}

