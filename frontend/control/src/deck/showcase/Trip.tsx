// Trip showcase: a stylised route map (projected from the stops' real coordinates, no map
// tiles), day tabs, the path drawing itself, and a running cost gauge.
import { motion } from "motion/react";
import { useState } from "react";
import { project, type TripView } from "./views";

const money = (n: number, c: string) => `${c === "INR" ? "₹" : `${c} `}${Math.round(n).toLocaleString("en-IN")}`;
const COSTS = ["#ffb020", "#fb923c", "#f472b6", "#a3e635", "#3df5ff", "#8b5cf6"];
const LINK = "text-[11px] text-[#ffb020] underline-offset-2 hover:underline";
const DATE = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export default function TripShowcase({ view }: { view: TripView }) {
  const [day, setDay] = useState(0);
  const all = view.days.flatMap((d) => d.stops);
  const at = project(all.length ? all : view.centre ? [view.centre] : []);
  const current = view.days[Math.min(day, view.days.length - 1)];
  const pts = (current?.stops ?? []).map((s) => ({ ...s, ...at(s) }));
  const total = view.total ?? view.costs.reduce((a, c) => a + c.amount, 0);
  const scale = Math.max(total, view.budget ?? 0, 1);

  return (
    <div className="grid gap-4 md:grid-cols-[1fr_14rem]">
      <div>
        <div className="mb-2 flex flex-wrap gap-1" role="tablist" aria-label="Itinerary days">
          {view.days.map((d, i) => (
            <button
              key={d.date}
              type="button"
              role="tab"
              aria-selected={i === day}
              onClick={() => setDay(i)}
              className={`rounded-md px-2 py-0.5 font-mono text-[11px] ${i === day ? "bg-[#ffb020] text-black" : "bg-white/5 text-slate-300 hover:bg-white/10"}`}
            >
              Day {i + 1}
            </button>
          ))}
        </div>
        <svg viewBox="0 0 100 62" className="h-64 w-full rounded-lg bg-white/[0.03]" role="img" aria-label={`Route for day ${day + 1}: ${pts.map((p) => p.name).join(", ") || "no stops"}`}>
          {all.map((s) => {
            const p = at(s);
            return <circle key={`all-${s.id}`} cx={p.x * 100} cy={p.y * 62} r="0.8" fill="#475569" />;
          })}
          {pts.length > 1 && (
            <motion.polyline
              key={`route-${day}`}
              points={pts.map((p) => `${p.x * 100},${p.y * 62}`).join(" ")}
              fill="none"
              stroke="#ffb020"
              strokeWidth="0.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 1.2, ease: "easeInOut" }}
            />
          )}
          {pts.map((p, i) => (
            <g key={`${day}-${p.id}`}>
              <motion.circle cx={p.x * 100} cy={p.y * 62} r="1.8" fill="#ffb020" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ delay: 0.2 + (i * 1.2) / Math.max(pts.length, 1) }} />
              <text x={p.x * 100 + 2.4} y={p.y * 62 + 1} fontSize="2.6" fill="#e2e8f0">
                {i + 1}. {p.name}
              </text>
            </g>
          ))}
        </svg>
        {current && (
          <p className="mt-1.5 text-[11px] text-slate-500">
            {DATE.format(new Date(`${current.date}T00:00:00Z`))} · {current.stops.map((s) => `${s.arrive} ${s.name}`).join(" → ") || "no stops"}
            {current.notes[0] ? ` · ${current.notes[0]}` : ""}
          </p>
        )}
        {current && current.stops.length > 0 && (
          <ol className="mt-2 space-y-1 text-[12px]" aria-label={`Stops on day ${day + 1}`}>
            {current.stops.map((s, i) => (
              <li key={s.id} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-[11px] text-slate-500">{s.arrive}</span>
                <span className="text-slate-200">
                  {i + 1}. {s.name}
                </span>
                {s.website && (
                  <a href={s.website} target="_blank" rel="noopener noreferrer" className={LINK}>
                    Website
                  </a>
                )}
                <a href={s.map} target="_blank" rel="noopener noreferrer" className={LINK}>
                  Map
                </a>
              </li>
            ))}
          </ol>
        )}
        {view.bookings.length > 0 && (
          <div className="mt-3">
            <div className="font-mono text-[10px] uppercase tracking-widest text-slate-400">Book these yourself</div>
            <ul className="mt-1 space-y-0.5 text-[12px]">
              {view.bookings.map((b) => (
                <li key={b.what} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-slate-300">{b.what}</span>
                  {b.url && (
                    <a href={b.url} target="_blank" rel="noopener noreferrer" className={LINK}>
                      Open site
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div>
        <div className="font-mono text-[10px] uppercase tracking-widest text-slate-400">Estimated cost</div>
        <div className="text-xl font-bold text-[#ffb020]">{money(total, view.currency)}</div>
        <div className="relative mt-2 flex h-3 overflow-hidden rounded-full bg-white/10" role="img" aria-label={view.costs.map((c) => `${c.label} ${money(c.amount, view.currency)}`).join(", ")}>
          {view.costs.map((c, i) => (
            <motion.div key={c.label} initial={{ width: 0 }} animate={{ width: `${(c.amount / scale) * 100}%` }} transition={{ duration: 0.6, delay: i * 0.12 }} style={{ background: COSTS[i % COSTS.length] }} />
          ))}
          {view.budget !== null && <div className="absolute inset-y-0 w-0.5 bg-white" style={{ left: `${(view.budget / scale) * 100}%` }} title="Your budget" />}
        </div>
        <ul className="mt-2 space-y-0.5 text-[11px] text-slate-400">
          {view.costs.map((c, i) => (
            <li key={c.label} className="flex items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: COSTS[i % COSTS.length] }} />
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <span className="font-mono">{money(c.amount, view.currency)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-slate-500">{view.budget !== null ? `Budget ${money(view.budget, view.currency)} (white line).` : "No budget given."} Prices are estimates; nothing is booked.</p>
      </div>
    </div>
  );
}
