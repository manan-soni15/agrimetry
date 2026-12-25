import { MONTH_NAMES } from "@/lib/rotation/engine";

export function ScoreSummary({ row }) {
  return <span className="ro-split">Suitability {row.suitability.toFixed(1)} · Resilience {row.resilience.score?.toFixed(1) ?? "unrated"}</span>;
}

export default function ResiliencePanel({ row }) {
  const r = row.resilience;
  const historical = r.cells[0];
  if (!historical) return <p className="vi-method-note">{r.reason} Only suitability is shown.</p>;
  return <section className="vi-white-panel ro-resilience">
    <div className="vi-panel-title"><div>
      <span className="vi-overline">CLIMATE RESILIENCE</span>
      <h2>{r.score.toFixed(1)} / 100</h2>
      <p>Combined score uses {100-row.resilienceWeight}% suitability and {row.resilienceWeight}% resilience. Each plan runs through the same {r.starts.length} overlapping {r.horizon}-year windows starting in {MONTH_NAMES[r.anchor]}.</p>
    </div></div>
    <div className="vi-table-scroll"><table>
      <thead><tr><th>Weather and water</th><th>Score</th><th>Unfavourable slots</th><th>Marginal slots</th><th>Windows with difficulty</th><th>Consecutive difficult years</th></tr></thead>
      <tbody>{r.cells.map(c=><tr key={c.key}><td>{c.label}</td><td>{c.score.toFixed(1)}</td>
        <td>{c.bad} / {c.seasonsAnalysed}</td><td>{c.marginal} / {c.seasonsAnalysed}</td>
        <td>{c.affected} / {c.windows}</td><td>{c.consecutive} / {c.windows} windows</td></tr>)}</tbody>
    </table></div>
    <p>Fit in the driest fifth of years, including ties ({r.dryYears.join(", ")}), averaged <strong>{(r.dryFit*100).toFixed(1)}%</strong>. Years are named by their start date.</p>
    <p>Historical slots with heat penalties {historical.heat} of {historical.heatRated} assessed. Dry spell penalties {historical.dry} of {historical.dryRated} assessed. Each indicator needs 80% daily coverage per slot.</p>
    <details><summary>Latest complete window starting in {r.starts.at(-1)}</summary>
      <ol>{r.dated.map((d,i)=><li key={i}>{d.period} · Slot {d.slot} · {d.crop} · {d.rating} · {Math.round(d.waterMm)} / {Math.round(d.needMm)} mm available / needed</li>)}</ol>
    </details>
    <details><summary>How these scores work</summary>
      <p>Window start years were {r.starts.join(", ")}. A difficult year has at least one slot below 50% fit. Slots below 75% but at least 50% are marginal. A window counts once if any two adjacent years are difficult.</p>
      <p>Each scenario rewards mean fit (55%), avoiding unfavourable slots (25%), avoiding difficult windows (10%) and avoiding consecutive difficult years (10%). Weights in total resilience are {r.cells.map(c=>c.label+" "+c.weight).join(", ")} and dry-year fit 10, scaled to {r.totalWeight} total parts.</p>
      <p>The delayed onset scenario removes the first 14 days of rain in {MONTH_NAMES[r.onset]}, the start of the wettest three months. It uses a proportional estimate when daily observations are missing. Sowing dates stay fixed. These overlapping replays are sensitivity tests, not probabilities of crop failure.</p>
    </details>
  </section>;
}
