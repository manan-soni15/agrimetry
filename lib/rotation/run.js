import { buildSoilProfile } from "../soil-health/interpret.js";
import { buildClimate, generateStrategies, soilForEngine } from "./engine.js";

export function runComparison({ history, soil, inputs }) {
  const climate = buildClimate(history.parameter, history.startYear, history.endYear, history.daily);
  if (!climate) throw new Error("Each calendar month needs at least five years of temperature and rain data.");
  const profile = inputs.useSoil && soil ? buildSoilProfile(soil.layers, soil.test) : null;
  const { ctx, ...strategies } = generateStrategies({ ...inputs, climate, soil: soilForEngine(profile) }, inputs.existing);
  const { series, ...normals } = ctx.climate;
  return { strategies, climate: normals };
}
