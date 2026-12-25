import { MODEL_VERSION } from "../replay/resilience.js";
import { CROP_BY_ID } from "./crops.js";

export function fieldKey(field, index = 0) {
  return String(field?.id ?? (field?.properties?.fieldName || "field-"+index));
}

export function readStored(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); }
  catch { return null; }
}
export function sameBoundary(a,b) {
  return !!a && !!b && a.type===b.type && JSON.stringify(a.coordinates)===JSON.stringify(b.coordinates);
}
const runKey = id => "agrimetry:comparison:v2:"+id;
export function saveRun(run) {
  localStorage.setItem(runKey(run.inputs.fieldId), JSON.stringify(run));
}
export function readRun(field,id) {
  const run=readStored(runKey(id));
  if (run?.model!==MODEL_VERSION || !sameBoundary(run.geometry,field?.geometry) ||
      run.inputs?.fieldId!==id || !run.history?.parameter || !run.results?.existing ||
      !Array.isArray(run.results.alternatives)) return null;
  const {inputs,history,results}=run;
  if (![1,2].includes(inputs.seasonsPerYear) || !Array.isArray(inputs.existing) ||
      !inputs.priorities || typeof inputs.useSoil!=="boolean" ||
      !Number.isInteger(history.startYear) || !Number.isInteger(history.endYear) ||
      history.startYear>history.endYear || history.endYear-history.startYear>150 ||
      !history.parameter.T2M || !history.parameter.PRECTOTCORR ||
      JSON.stringify(inputs.existing)!==JSON.stringify(results.existing.cropIds)) return null;
  const rows=[results.existing,...results.alternatives];
  if (!rows.every(row=>Array.isArray(row?.cropIds) && row.cropIds.length>=2 && row.cropIds.length<=4 &&
    row.cropIds.every(key=>Object.hasOwn(CROP_BY_ID,key)) && Array.isArray(row.resilience?.cells) &&
    Array.isArray(row.schedule) && row.schedule.length===row.cropIds.length &&
    row.schedule.every((slot,i)=>slot?.cropId===row.cropIds[i]) &&
    Array.isArray(row.crops) && Array.isArray(row.breakdown) && Number.isFinite(row.suitability) &&
    Number.isFinite(row.total))) return null;
  return run;
}
export function readTest(field,id) {
  const test=readStored("agrimetry:soil-test:v1:"+id);
  if (test?.geometry && !sameBoundary(test.geometry,field?.geometry)) return null;
  const values=test?.values ?? test;
  return values && typeof values==="object" && !Array.isArray(values) ? values : null;
}
