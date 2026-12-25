// Run with npm test. Fixtures are synthetic and all upstream requests are mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (name) => import(pathToFileURL(resolve('lib', name + '.js')).href);
const { buildClimate, buildWeights, DEFAULT_PRIORITIES, generateStrategies, makeContext,
  evaluateRotation, MIN_TEMP_FIT, seasonTemperatureFit } = await load('rotation/engine');
const { CROP_BY_ID } = await load('rotation/crops');
const { applyScenario, buildSeries, replayRotation, seasonOutcome } = await load('replay/analysis');
const { buildSoilProfile } = await load('soil-health/interpret');
const { classifyMonth, detectBareFieldPeriods } = await load('bare-field/analysis');
const { buildPassport } = await load('passport/build');

function record(temp = 35, mmPerDay = 5, endYear = 2006) {
  const parameter = { T2M: {}, PRECTOTCORR: {} };
  for (let y = 2001; y <= endYear; y++) {
    for (let m = 1; m <= 12; m++) {
      const key = String(y) + String(m).padStart(2,'0');
      const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      parameter.T2M[key] = temp;
      parameter.PRECTOTCORR[key] = typeof mmPerDay === 'function' ? mmPerDay(y, days) : mmPerDay;
    }
  }
  return { parameter, startYear: 2001, endYear, daily: null };
}
const normals = h => buildClimate(h.parameter, h.startYear, h.endYear);
const series = h => buildSeries(h.parameter, h.startYear, h.endYear, h.daily);
function report(mmPerDay = 5) {
  return buildPassport({
    now: new Date('2026-01-01T00:00:00Z'),
    field: { name: 'Fictional field', centre: { latitude: 0, longitude: 0 }, areaHa: 1 },
    inputs: { existing: ['rice','maize'], irrigation: 'rainfed', seasonsPerYear: 1,
      priorities: DEFAULT_PRIORITIES, equipment: null, marketCrops: [] },
    data: {
      climateHistory: record(35, mmPerDay),
      soil: { soilMoisture: {
        available: true, kind: 'wetness', units: 'fraction',
        source: { name: 'NASA POWER Hydrology soil wetness (MERRA-2)', nativeResolutionMetres: 50000 },
        summary: { latest: { surface: 0.35, rootZone: 0.45 } }
      } }
    }
  });
}

test('Control | farmer weights sum to 100', () => {
  const weights = buildWeights({water:5, market:1});
  assert.ok(Math.abs(Object.values(weights).reduce((a,b) => a+b,0) - 100) < 1e-8);
});
test('Control | farmer pH overrides mapped pH, and carbon percent converts to g/kg', () => {
  const p = buildSoilProfile({phh2o:{'0-5cm':{mean:7.7}}}, {ph:6.3,socPercent:1.2});
  assert.equal(p.effective.phh2o,6.3);
  assert.equal(p.origin.phh2o,'farmer');
  assert.equal(p.effective.soc,12);
});
test('Control | applying a stress scenario leaves the original series unchanged', () => {
  const s = series(record(25, 3));
  const v = applyScenario(s,{rainPct:-20,tempDelta:2});
  assert.equal(s.months[0].temp,25);
  assert.equal(v.months[0].temp,27);
  assert.ok(Math.abs(v.months[0].rain - 0.8 * s.months[0].rain) < 1e-8);
  assert.equal(s.months[0].rain,93);
});
test('Control | an incomplete cross-year season is excluded', () => {
  assert.equal(seasonOutcome(CROP_BY_ID.wheat,10,2006,series(record(18))),null);
});
test('Control | a low-coverage month is individually classified as unknown', () => {
  assert.equal(classifyMonth({meanNdvi:0.12,validPixelFraction:0.10}),'unknown');
});
test('Regression | equal rainfall means with different dry-year risk', t => {
  const winners=[];
  for (const alternating of [false,true]) {
    const h = record(30,(year,days) => (alternating ? (year % 2 ? 20 : 180) : 100)/days,2024);
    const climate = normals(h);
    assert.ok(Math.abs(climate.annualRainMm - 1200) < 1e-6);
    const { alternatives } = generateStrategies({climate,irrigation:'rainfed',seasonsPerYear:1},['sorghum','maize']);
    assert.ok(alternatives.length > 0);
    winners.push(alternatives[0].cropIds);
    assert.ok(alternatives[0].resilience.score>0);
    for (const option of alternatives.slice(0,2)) {
      const r = replayRotation(option.schedule, series(h), 'rainfed').summary;
      const bad = Math.round(r.unfavourableShare * r.seasonsAnalysed);
      t.diagnostic([alternating ? 'alternating' : 'steady',option.cropIds.join(' / '),
        option.total.toFixed(2) + ' points',bad + '/' + r.seasonsAnalysed + ' unfavourable crop-seasons'].join(' | '));
    }
  }
  assert.notDeepEqual(winners[0],winners[1]);
});

test('Regression | missing precipitation cannot silently become a zero-rain climate', () => {
  const h = record();
  for (const key of Object.keys(h.parameter.PRECTOTCORR)) h.parameter.PRECTOTCORR[key] = -999;
  const c = normals(h);
  assert.ok(c == null || c.annualRainMm == null, 'Entirely missing precipitation produced ' + c?.annualRainMm + ' mm/year');
});
test('Regression | every suggested crop clears the advertised temperature minimum', () => {
  const climate = normals(record(35,5));
  const {alternatives} = generateStrategies({climate}, ['rice','maize']);
  const violations = alternatives.flatMap(r => r.schedule.map(({cropId}) => {
    const crop = CROP_BY_ID[cropId];
    return [cropId,seasonTemperatureFit(crop,Array(crop.months).fill(35))];
  })).filter(([, fit]) => fit < MIN_TEMP_FIT - 1e-8);
  assert.deepEqual(violations,[]);
});
test('Regression | unavailable daily temperatures cannot mean zero hot days', () => {
  const h = record(24,5);
  h.daily = {startYear:2001,tmax:Array(2191).fill(null),rain:Array(2191).fill(5)};
  const o = seasonOutcome(CROP_BY_ID.maize,0,2002,series(h));
  assert.ok(o.extremes?.hotDays == null, 'All Tmax missing, reported hot days = ' + o.extremes?.hotDays);
});
test('Regression | a cloudy month does not count as sparse or affect the gap mean', () => {
  const monthly = [0.15,0.90,0.15].map((meanNdvi,i) => ({
    month:'2021-0'+(i+1),meanNdvi,validPixelFraction:i === 1 ? 0.10 : 0.80
  }));
  const {periods} = detectBareFieldPeriods(monthly);
  assert.ok(periods.length);
  for (const p of periods) {
    assert.equal(p.sparseMonths,0);
    assert.ok(Math.abs(p.meanNdvi - 0.15) < 1e-6);
  }
});
test('Regression | the MERRA-2 fallback retains its identity and units in the evidence ledger', () => {
  const ledger = report().entries[0].evidenceLedger;
  const text = ledger.map(x => x.claim+' '+x.evidence).join(' ');
  assert.ok(/MERRA-2/i.test(text) && /fraction/i.test(text) && !/m³\/m³/.test(text),
    'Missing MERRA-2 wetness attribution or incorrect volumetric units');
});
test('Regression | monthly-only data cannot be reported as daily observations used', () => {
  const source = report().sources.find(s => s.id === 'power-climate');
  assert.doesNotMatch(source.detail,/monthly and daily/i);
});
test('Regression | changed weather evidence produces a distinct passport revision', () => {
  const a = report(5), b = report(2);
  assert.notEqual(a.climate.annualRainMm,b.climate.annualRainMm);
  assert.notEqual(a.id,b.id,'Annual rain and the scores changed, but the report identifier stayed the same');
});
test('Regression | heat flags, rating and available evidence', t => {
  for (const high of [30,42]) {
    const h = record(24,5);
    h.daily = {startYear:2001,tmax:Array(2191).fill(high),rain:Array(2191).fill(5)};
    const o = seasonOutcome(CROP_BY_ID.maize,0,2002,series(h));
    t.diagnostic('Tmax '+high+' C, '+o.extremes?.hotDays+' hot days, '+o.rating_label+', fit '+o.fit);
    assert.ok(Number.isFinite(o.fit));
    assert.equal(o.rating, high===42?1:2);
  }
});
test('Regression | unknown soil, per-slot display and weight', t => {
  const row = evaluateRotation(['rice','maize'],makeContext({climate:normals(record()),soil:null}));
  t.diagnostic('Slot soil fit '+row.schedule[0].soilFit+', score '+row.scores.soil+
    ', contribution '+row.breakdown.find(x=>x.key==='soil')?.contribution?.toFixed(2));
  assert.ok(row.missing.length);
  for (const key of ['soil','market','equipment']) {
    assert.equal(row.scores[key],null);
    assert.equal(row.breakdown.find(b=>b.key===key).weight,0);
  }
  assert.ok(Math.abs(row.breakdown.reduce((a,b)=>a+b.weight,0)-100)<1e-8);
  assert.ok(Math.abs(row.breakdown.reduce((a,b)=>a+b.contribution,0)-row.total)<1e-8);
});
test('Regression | an HTTP 200 with no valid soil data should try a working fallback', async t => {
  const { fetchNasaSmapSoilMoisture } = await load('soil-health/nasa-smap');
  let calls = 0;
  t.mock.method(globalThis,'fetch',async url => {
    calls++;
    const q = new URL(url).searchParams;
    const day = q.get('end');
    const parameter = q.get('parameters').includes('SFMC')
      ? {SFMC:{[day]:-999},RZMC:{[day]:-999}}
      : {GWETTOP:{[day]:0.42},GWETROOT:{[day]:0.51}};
    return Response.json({properties:{parameter}});
  });
  const result = await fetchNasaSmapSoilMoisture([0,0]);
  assert.ok(result.available && result.kind === 'wetness',
    'Valid alternative was missed after ' + calls + ' simulated provider request(s)');
});

const {parseSlots} = await load('rotation/engine');
const {createComparison,scheduleConflict,MODEL_VERSION} = await load('replay/resilience');
const {passportToMarkdown} = await load('passport/export');
const {runComparison} = await load('rotation/run');
const {saveRun,readRun,readTest} = await load('rotation/snapshot');

test('Trailing blank crops are ignored, interior gaps and incomplete pairs fail',()=>{
  assert.deepEqual(parseSlots(['rice','maize','',''],2),['rice','maize']);
  assert.throws(()=>parseSlots(['rice','','maize','wheat'],2));
  assert.throws(()=>parseSlots(['rice','maize','wheat'],2));
  assert.throws(()=>parseSlots(['rice','unknown'],1));
  assert.throws(()=>parseSlots(['rice'],1));
});

test('Complete windows preserve repeated slots and match durations of different rotations',()=>{
  const climate=normals(record(26,4,2020));
  const pair=[{cropId:'maize',sowIndex:1},{cropId:'maize',sowIndex:1}];
  const trial=createComparison(climate,1,'rainfed',[2,3]);
  const a=trial.assess(pair), b=trial.assess([...pair,{cropId:'rice',sowIndex:0}]);
  assert.equal(a.horizon,6);
  assert.deepEqual(a.starts,b.starts);
  assert.equal(a.cells[0].seasonsAnalysed,6*a.starts.length);
  assert.equal(a.cells[0].seasonsAnalysed,b.cells[0].seasonsAnalysed);
  assert.equal(a.cells[0].perCrop.length,2);
  assert.equal(a.cells[0].perCrop[0].seasons,3*a.starts.length);
  assert.deepEqual(a.dated.map(x=>x.slot),[1,2,1,2,1,2]);
  assert.equal(a.score,trial.assess(pair,false).score);
  assert.equal(replayRotation(pair,climate.series,'rainfed').crops.length,2);
  assert.ok(!a.cells.some(c=>c.key==='restricted'));
});

test('Double cropping uses one year per pair including the January rollover',()=>{
  const climate=normals(record(24,3,2020));
  climate.warmStart=7;
  const trial=createComparison(climate,2,'limited',[2,4]);
  const pair=[{cropId:'maize',sowIndex:7},{cropId:'wheat',sowIndex:1}];
  const r=trial.assess(pair);
  const start=r.starts.at(-1);
  assert.ok(r.dated[0].period.includes('Aug '+start));
  assert.ok(r.dated[1].period.includes('Feb '+(start+1)));
  assert.ok(r.dated[3].period.includes('Feb '+(start+2)));
  assert.ok(r.cells.some(c=>c.key==='restricted'));
  assert.equal(r.totalWeight,100);
  assert.ok(scheduleConflict([{cropId:'wheat',sowIndex:11},{cropId:'maize',sowIndex:0}],1,0));
  assert.ok(scheduleConflict([{cropId:'maize',sowIndex:7},{cropId:'wheat',sowIndex:9}],2,7));
});

test('A missing month invalidates all crossing windows and insufficient evidence gives no resilience score',()=>{
  const h=record(25,4,2020);
  delete h.parameter.PRECTOTCORR['201002'];
  const r=createComparison(normals(h),1,'rainfed',[3]);
  assert.ok(r.info.starts.length);
  assert.ok(r.info.starts.every(y=>y>2010 || y+3<2010));
  const plan=[{cropId:'maize',sowIndex:0},{cropId:'rice',sowIndex:0}];
  const short=createComparison(normals(record(25)),1,'rainfed',[2,3]).assess(plan);
  assert.equal(short.score,null);
  assert.match(short.reason,/few complete/);
});

test('Consecutive dry years lower resilience and increase difficult-window counts',()=>{
  const assess=h=>createComparison(normals(h),1,'rainfed',[3]).assess(Array(3).fill({cropId:'rice',sowIndex:3}));
  const good=assess(record(25,12,2020)), dry=assess(record(25,y=>y===2010||y===2011?0:12,2020));
  assert.ok(dry.score<good.score);
  assert.ok(dry.cells[0].consecutive>0 && dry.cells[0].consecutive<=dry.cells[0].affected);
  assert.ok(dry.dryYears.includes(2010) && dry.dryYears.includes(2011));
  assert.ok(dry.dryFit<good.dryFit);
});

test('Delayed onset and irrigation restriction change supply without mutating weather',()=>{
  const h=record(25,4,2020);
  const weather=series(h);
  const late=applyScenario(weather,{delayDays:14});
  assert.equal(weather.months[weather.onset].rain-late.months[weather.onset].rain,56);
  const crop=CROP_BY_ID.maize;
  const full=seasonOutcome(crop,0,2002,weather,'limited');
  const restricted=seasonOutcome(crop,0,2002,applyScenario(weather,{irrigationFactor:0.5}),'limited');
  assert.equal(full.irrigationMm,200);
  assert.equal(restricted.irrigationMm,100);
  assert.ok(Math.abs(full.supplyMm-restricted.supplyMm-100)<1e-8);
});

test('Dry spells affect fit and missing days break a run',()=>{
  const h=record(25,4,2006);
  const daily={startYear:2001,tmax:Array(2191).fill(30),rain:Array(2191).fill(4)};
  h.daily=daily;
  daily.rain.fill(0,365,385);
  const a=seasonOutcome(CROP_BY_ID.maize,0,2002,series(h));
  assert.equal(a.extremes.longestDrySpell,20);
  assert.ok(a.fit<a.baseFit);
  daily.rain[375]=null;
  const b=seasonOutcome(CROP_BY_ID.maize,0,2002,series(h));
  assert.equal(b.extremes.longestDrySpell,10);
  assert.equal(b.dryPenalty,0);
});

test('Saved results, JSON and Markdown share scores, dates, evidence and soil choice',()=>{
  const inputs={fieldId:'f',existing:['sorghum','maize'],marketCrops:['maize'],seasonsPerYear:1,
    irrigation:'rainfed',priorities:DEFAULT_PRIORITIES,useSoil:false,resilienceWeight:60};
  const history=record(30,4,2021);
  const soil={test:{ph:6.3}};
  const {strategies}=runComparison({inputs,history,soil});
  const data={results:JSON.parse(JSON.stringify(strategies)),climateHistory:history,soil};
  const field={name:'Test farm',centre:{latitude:27,longitude:76}};
  const report=buildPassport({field,inputs,data});
  assert.equal(report.soil,null);
  assert.equal(report.sources.find(s=>s.id==='soil-test').status,'skipped');
  const md=passportToMarkdown(report);
  assert.equal(report.entries.length,strategies.alternatives.length+1);
  assert.ok(report.entries.length>3);
  report.entries.forEach((entry,i)=>{
    const source=[strategies.existing,...strategies.alternatives][i];
    assert.equal(entry.total,source.total);
    assert.ok(Math.abs(entry.total-entry.suitability*0.4-entry.resilience.score*0.6)<1e-8);
    assert.deepEqual(entry.schedule,source.schedule);
    assert.ok(md.includes(entry.resilience.dated[0].period));
    assert.ok(md.includes(entry.resilience.score.toFixed(1)));
  });
  assert.doesNotMatch(md,/undefined|NaN|null\/100/);
  assert.equal(report.id,buildPassport({field,inputs,data,now:new Date(0)}).id);
  assert.equal(report.model,MODEL_VERSION);
});

test('Disabling the risk weight ranks by suitability and keeps a strong existing rotation',()=>{
  const climate=normals(record(30,4,2022));
  const setting={climate,resilienceWeight:0};
  const top=generateStrategies(setting,['maize','rice']).alternatives[0];
  const r=generateStrategies(setting,top.cropIds);
  assert.equal(r.existing.total,r.existing.suitability);
  assert.ok(r.existing.total>=r.alternatives[0].total);
  assert.match(r.message,/current rotation leads/);
});

test('Field identity, geometry and model version protect saved runs and test data',()=>{
  const mock=new Map();
  const before=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>mock.get(key),setItem:(key,value)=>mock.set(key,value)
  }});
  try {
    const geometry={type:'Polygon',coordinates:[[[1,1],[1,2],[2,1],[1,1]]]};
    const field={geometry};
    const inputs={fieldId:'123',existing:['rice','maize'],irrigation:'rainfed',seasonsPerYear:1,useSoil:false,priorities:DEFAULT_PRIORITIES};
    const history=record();
    const {strategies}=runComparison({inputs,history});
    const run={model:MODEL_VERSION,geometry,inputs,history,results:strategies};
    saveRun(run);
    assert.ok(readRun(field,'123'));
    assert.equal(readRun(field,'321'),null);
    const changed={geometry:{...geometry,coordinates:[]}};
    assert.equal(readRun(changed,'123'),null);
    mock.set('agrimetry:soil-test:v1:123',JSON.stringify({geometry,values:{ph:6}}));
    assert.equal(readTest(field,'123').ph,6);
    assert.equal(readTest(changed,'123'),null);
    saveRun({...run,model:'old'});
    assert.equal(readRun(field,'123'),null);
  } finally {
    if (before) Object.defineProperty(globalThis,'localStorage',before);
    else delete globalThis.localStorage;
  }
});

test('Missing calendar days interrupt dry spells and an empty month stays unrated',async t=>{
  const {analyzeWaterStress}=await load('water-stress/analysis');
  t.mock.method(globalThis,'fetch',async url=>{
    const end=new URL(url).searchParams.get('end');
    const rain={};
    for(let ms=Date.UTC(2001,0,1);;ms+=86400000){
      const d=new Date(ms).toISOString().slice(0,10).replaceAll('-','');
      if (d>end) break;
      if (d.slice(0,6)===end.slice(0,6)) continue;
      rain[d]=4;
    }
    const last=Date.UTC(+end.slice(0,4),+end.slice(4,6)-1,0);
    for(let i=0;i<9;i++){
      const key=new Date(last-86400000*i).toISOString().slice(0,10).replaceAll('-','');
      if (i===4) delete rain[key];
      else rain[key]=0;
    }
    return Response.json({properties:{parameter:{PRECTOTCORR:rain}}});
  });
  const result=await analyzeWaterStress({latitude:27,longitude:76,months:6});
  assert.equal(result.summary.latestLevel,null);
  assert.equal(result.summary.latestLabel,'Unrated');
  assert.equal(result.summary.currentDrySpellDays,null);
  assert.equal(result.summary.longestDrySpell.days,4);
  assert.equal(result.summary.last30,null);
  assert.equal(result.monthly.length,6);
});

test('Partial soil texture and inconsistent totals remain unclassified',()=>{
  assert.equal(buildSoilProfile(null,{sand:'55'}).texture,null);
  assert.equal(buildSoilProfile(null,{sand:'55',clay:'35',silt:'45'}).texture,null);
  assert.ok(buildSoilProfile(null,{sand:'55',clay:'20',silt:'25'}).texture);
});

test('A daily-only weather revision changes the passport ID even when the monthly averages are unchanged',()=>{
  const h=record(26,4,2017);
  const input={field:{name:'Farm',centre:{latitude:10,longitude:18}},inputs:{
    existing:['maize','rice'],seasonsPerYear:1,irrigation:'rainfed',useSoil:false,
    priorities:DEFAULT_PRIORITIES},data:{climateHistory:h}};
  const a=buildPassport(input);
  h.daily={startYear:2001,rain:[],tmax:Array(6300).fill(44)};
  const b=buildPassport(input);
  assert.equal(a.climate.annualRainMm,b.climate.annualRainMm);
  assert.notEqual(a.id,b.id);
  assert.ok(a.entries[0].resilience.score>b.entries[0].resilience.score);
  assert.ok(b.entries[0].history.summary.heatRated>0);
  assert.equal(b.entries[0].history.summary.dryRated,0);
});

