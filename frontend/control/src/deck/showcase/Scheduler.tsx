// Scheduler showcase: the week's timetable grid, sessions snapping into their slots, a
// coverage ring per subject (scheduled hours vs needed hours).
import { motion } from "motion/react";
import { RingTimer } from "../Timeline";
import type { SchedulerView } from "./views";

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
};
const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", timeZone: "UTC" });

export default function SchedulerShowcase({ view }: { view: SchedulerView }) {
  const colour = new Map(view.subjects.map((s) => [s.id, s.colour]));
  const mins = view.sessions.flatMap((s) => [toMin(s.start), toMin(s.end)]);
  const lo = mins.length ? Math.floor(Math.min(...mins) / 60) * 60 : 9 * 60;
  const hi = mins.length ? Math.ceil(Math.max(...mins) / 60) * 60 : 18 * 60;
  const span = Math.max(hi - lo, 60);
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => lo / 60 + i);

  return (
    <div>
      <ul className="mb-4 flex flex-wrap gap-4" aria-label="Coverage per subject">
        {view.subjects.map((s) => {
          const f = s.required ? s.scheduled / s.required : 0;
          return (
            <li key={s.id} className="flex items-center gap-2 text-xs">
              <RingTimer fraction={f} color={s.colour} label={`${s.id}: ${s.scheduled.toFixed(1)} of ${s.required.toFixed(1)} hours scheduled`} />
              <span className="font-semibold capitalize text-slate-200">{s.id}</span>
              <span className="font-mono text-slate-500">
                {s.scheduled.toFixed(1)}/{s.required.toFixed(1)} h
              </span>
            </li>
          );
        })}
      </ul>
      {view.days.length > 0 ? (
        <div className="grid grid-cols-[2.5rem_repeat(7,1fr)] gap-1 text-[10px]" role="table" aria-label="First week of the timetable">
          <div role="rowgroup" className="contents">
            <div role="row" className="contents">
              <span role="columnheader" />
              {view.days.map((d) => (
                <span key={d} role="columnheader" className="text-center font-mono text-slate-400">
                  {DAY.format(new Date(`${d}T00:00:00Z`))}
                </span>
              ))}
            </div>
          </div>
          <div className="relative" style={{ height: `${(span / 60) * 34}px` }} aria-hidden>
            {hours.map((h) => (
              <span key={h} className="absolute right-1 -translate-y-1/2 font-mono text-slate-600" style={{ top: `${((h * 60 - lo) / span) * 100}%` }}>
                {String(h).padStart(2, "0")}
              </span>
            ))}
          </div>
          {view.days.map((d) => (
            <div key={d} role="cell" className="relative rounded-md bg-white/[0.03]" style={{ height: `${(span / 60) * 34}px` }}>
              {view.sessions
                .filter((s) => s.date === d)
                .map((s, i) => {
                  const c = colour.get(s.subject) ?? "#8b5cf6";
                  return (
                    <motion.div
                      key={`${s.start}-${i}`}
                      initial={{ opacity: 0, y: -14, scale: 0.85 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={{ type: "spring", stiffness: 380, damping: 22, delay: view.days.indexOf(d) * 0.06 + i * 0.05 }}
                      className="absolute inset-x-0.5 overflow-hidden rounded px-1 py-0.5 leading-tight"
                      style={{
                        top: `${((toMin(s.start) - lo) / span) * 100}%`,
                        height: `${((toMin(s.end) - toMin(s.start)) / span) * 100}%`,
                        background: `${c}33`,
                        boxShadow: `inset 2px 0 0 ${c}`,
                      }}
                      title={`${s.subject} · ${s.start}–${s.end} · ${s.topic}`}
                    >
                      <span className="block truncate font-semibold capitalize" style={{ color: c }}>
                        {s.subject}
                      </span>
                      <span className="block truncate text-slate-400">{s.kind === "revision" ? "revision" : s.topic}</span>
                    </motion.div>
                  );
                })}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-slate-500">No sessions placed yet.</p>
      )}
      <p className="mt-3 text-[11px] text-slate-500">
        {view.total} session{view.total === 1 ? "" : "s"} in total{view.days.length ? " (first week shown)" : ""}
        {view.solver ? ` · solver ${view.solver.toLowerCase()}` : ""}
        {view.feasible === false ? " · not every subject fits" : ""}
        {view.warnings.length ? ` · ${view.warnings[0]}` : ""}
      </p>
    </div>
  );
}
