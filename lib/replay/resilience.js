// Compare fixed planting schedules over identical, complete rolling windows.
// Each result describes the model on these data, never a probability of crop loss.
import { CROP_BY_ID } from "../rotation/crops.js";
import { applyScenario, SCENARIO_PRESETS, seasonOutcome } from "./analysis.js";

export const MODEL_VERSION = "rotation-2.0";
export const DEFAULT_RESILIENCE_WEIGHT = 35;
export const MIN_WINDOWS = 3;
export const SCENARIO_WEIGHTS = { baseline: 40, drier: 10, warmer: 10, hotDry: 15, late: 10, restricted: 5 };
const gcd = (a,b) => b ? gcd(b,a%b) : a;
const wrap = m => (m+12)%12;
const offset = (slot,index,perYear,anchor) =>
  Math.floor(index/perYear)*12 + wrap(slot.sowIndex-anchor);

export function scheduleConflict(schedule, perYear, anchor) {
  if (!schedule.length || schedule.length % perYear) return "Complete all season pairs.";
  const cycle = schedule.length/perYear * 12;
  for (let i=0;i<schedule.length;i++) {
    const slot=schedule[i], crop=CROP_BY_ID[slot.cropId];
    if (!crop || !Number.isInteger(slot.sowIndex) || slot.sowIndex<0 || slot.sowIndex>11)
      return "A crop has no planting window for this system.";
    const start=offset(slot,i,perYear,anchor);
    if (Math.floor(start/(12/perYear))!==i) return "A planting month falls outside its season.";
    const j=(i+1)%schedule.length;
    const next=offset(schedule[j],j,perYear,anchor)+(j===0?cycle:0);
    if (start+crop.months>next) return crop.name+" overlaps the next sowing. Check the harvest and planting dates.";
  }
  return null;
}

export function createComparison(climate, perYear, irrigation, lengths, extraPresets = []) {
  const series=climate.series;
  const anchor=perYear===2 ? climate.warmStart : 0;
  // Repeat shorter cycles to the least common multiple, never truncate a plan.
  const durations=lengths.filter(n=>n>0 && n%perYear===0).map(n=>n/perYear);
  const horizon=Math.max(2,durations.reduce((a,b)=>a*b/gcd(a,b),1));
  const presets=SCENARIO_PRESETS.filter(p=>irrigation!=="rainfed" || p.key!=="restricted").concat(extraPresets);
  const scenarios=series ? presets.map(p=>applyScenario(series,p)) : [];
  const starts=[];
  const years=[];
  if (series) {
    // In annual mode reserve the longest possible winter spill for ALL plans.
    const spill=perYear===1 ? Math.max(...Object.values(CROP_BY_ID).map(c=>c.months))-1 : 0;
    for (let y=series.startYear;y<=series.endYear;y++) {
      const from=(y-series.startYear)*12+anchor;
      const valid=(i)=>series.months[i]?.rain!=null && series.months[i].temp!=null;
      const twelve=series.months.slice(from,from+12);
      if (twelve.length===12 && twelve.every(m=>m.rain!=null && m.temp!=null)) {
        years.push({year:y,rain:twelve.reduce((sum,m)=>sum+m.rain,0)});
      }
      if (from<2 || series.months[from-2]?.rain==null || series.months[from-1]?.rain==null) continue;
      let complete=true;
      for (let i=from;i<from+horizon*12+spill;i++) if (!valid(i)) {complete=false;break;}
      if (complete) starts.push(y);
    }
  }
  const inWindow=years.filter(v=>starts.some(start=>v.year>=start && v.year<start+horizon));
  const ordered=inWindow.sort((a,b)=>a.rain-b.rain);
  const cutoff=ordered[Math.ceil(ordered.length/5)-1]?.rain;
  const dryYears=ordered.filter(item=>item.rain<=cutoff).map(item=>item.year).sort();
  const drySet=new Set(dryYears);
  const count=starts.length*horizon*perYear;
  const info={anchor,horizon,starts,dryYears,onset:series?.onset,coverage:series?.coverage,presets};
  const cache=new Map();
  // A given crop in the same month has identical historical outcomes across plans.
  function column(slot) {
    const key=slot.cropId+":"+slot.sowIndex;
    if (!cache.has(key)) {
      const calendarShift=slot.sowIndex<anchor ? 1 : 0;
      const data=scenarios.map(weather=>{
        const byYear=[];
        for (const y of inWindow) {
          byYear[y.year-series.startYear]=seasonOutcome(CROP_BY_ID[slot.cropId],slot.sowIndex,y.year+calendarShift,weather,irrigation);
        }
        return byYear;
      });
      cache.set(key,data);
    }
    return cache.get(key);
  }

  function assess(schedule, details=true) {
    const conflict=scheduleConflict(schedule,perYear,anchor);
    const reason=conflict || (starts.length<MIN_WINDOWS ? "Too few complete shared windows to estimate resilience." : null);
    if (reason) return {score:null, reason, cells:[], ...info};
    const columns=schedule.map(column);
    const cells=[];
    let weighted=0, totalWeight=0, drySum=0, dryCount=0;
    for (let k=0;k<scenarios.length;k++) {
      let bad=0, good=0, affected=0, consecutive=0, sum=0, heat=0, dry=0, heatRated=0, dryRated=0;
      const affectedStarts=[];
      const perCrop=details ? schedule.map(s=>({cropId:s.cropId,name:CROP_BY_ID[s.cropId].name,seasons:0,bad:0})) : null;
      for (const start of starts) {
        let lastBad=false, any=false, pair=false;
        for (let i=0;i<horizon;i++) {
          let badYear=false;
          const year=start+i;
          for (let j=0;j<perYear;j++) {
            const idx=(i*perYear+j)%columns.length;
            const o=columns[idx][k][year-series.startYear];
            if (!o) return {...info,score:null,reason:"Incomplete season data.",cells:[]};
            sum+=o.fit;
            if (o.rating===2) good++;
            if (o.rating===0) {bad++;badYear=true;any=true;}
            if (details) {
              if (o.extremes?.hotDays!=null) heatRated++;
              if (o.extremes?.longestDrySpell!=null) dryRated++;
              if (o.heatPenalty>0) heat++;
              if (o.dryPenalty>0) dry++;
              perCrop[idx].seasons++;
              if (o.rating===0) perCrop[idx].bad++;
            }
            if (k===0 && drySet.has(year)) {drySum+=o.fit;dryCount++;}
          }
          if (lastBad && badYear) pair=true;
          lastBad=badYear;
        }
        if (any) {affected++;if(details) affectedStarts.push(start);}
        if (pair) consecutive++;
      }
      // Fit 55%, avoiding unfavourable slots 25%, avoiding any bad season
      // in a window 10%, avoiding two successive difficult years 10%.
      const value=0.55*sum/count+0.25*(1-bad/count)+0.1*(1-affected/starts.length)+0.1*(1-consecutive/starts.length);
      const preset=presets[k], weight=SCENARIO_WEIGHTS[preset.key] ?? 0;
      weighted+=weight*value;
      totalWeight+=weight;
      if (details) {
        for (const row of perCrop) row.unfavourableShare=row.bad/row.seasons;
        const worst=perCrop.reduce((a,b)=>a.unfavourableShare>=b.unfavourableShare?a:b);
        cells.push({key:preset.key,label:preset.label,weight,score:value*100,
          meanFit:sum/count,seasonsAnalysed:count,unfavourableShare:bad/count,favourableShare:good/count,
          notFavourableShare:1-good/count,bad,good,marginal:count-good-bad,affected,consecutive,
          affectedStarts,windows:starts.length,heat,dry,heatRated,dryRated,perCrop,worstCrop:worst.bad?worst:null});
      }
    }
    const dryFit=dryCount ? drySum/dryCount : null;
    if (dryFit!=null) {weighted+=10*dryFit;totalWeight+=10;}
    const score=100*weighted/totalWeight;
    if (!details) return {score};
    const dated = Array.from({length:horizon*perYear}, (_,i)=>{
      const idx=i%schedule.length;
      const y=starts.at(-1)+Math.floor(i/perYear);
      const o=columns[idx][0][y-series.startYear];
      return {slot:idx+1, cropId:schedule[idx].cropId, crop:CROP_BY_ID[schedule[idx].cropId].name,
        period:o.label, fit:o.fit, rating:o.rating_label, waterMm:o.supplyMm, needMm:o.needMm};
    });
    return {...info,score,cells,dryFit,dryCount,totalWeight,dated,reason:null};
  }
  return {assess,info};
}
