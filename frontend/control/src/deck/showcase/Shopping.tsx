// Shopping showcase: product cards that re-rank themselves as scores arrive, a crown on the
// best pick, and a price-history sparkline when there is history (and a plain note when not).
import { Crown } from "lucide-react";
import { motion } from "motion/react";
import type { ShoppingView } from "./views";

const money = (n: number, c: string) => `${c === "INR" ? "₹" : `${c} `}${Math.round(n).toLocaleString("en-IN")}`;

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return <span className="text-[10px] text-slate-500">No price history yet</span>;
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const d = points.map((p, i) => `${(i / (points.length - 1)) * 60},${18 - ((p - lo) / Math.max(hi - lo, 1)) * 16}`).join(" ");
  return (
    <svg width="62" height="20" viewBox="0 0 62 20" role="img" aria-label={`Price history: ${points.join(", ")}`}>
      <polyline points={d} fill="none" stroke="#ff3df0" strokeWidth="1.5" />
    </svg>
  );
}

export default function ShoppingShowcase({ view }: { view: ShoppingView }) {
  return (
    <div>
      <ol className="grid gap-2 sm:grid-cols-2">
        {view.cards.map((c) => {
          const best = c.rank === 1;
          return (
            <motion.li
              key={c.id}
              layout
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: "spring", stiffness: 300, damping: 26 }}
              className="relative rounded-lg bg-white/[0.03] p-2.5 text-xs"
              style={best ? { boxShadow: "inset 0 0 0 1px #ff3df088, 0 0 24px -10px #ff3df0" } : undefined}
            >
              <div className={`flex items-start gap-2 ${c.withinBudget === false || c.missing.length ? "opacity-50" : ""}`}>
                <span className="mt-0.5 w-5 shrink-0 font-mono text-[11px] text-slate-500">{c.rank !== null ? `#${c.rank}` : "–"}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {best && <Crown size={14} className="shrink-0 text-[#ff3df0]" aria-label="Best pick" />}
                    <span className="truncate font-semibold text-slate-100" title={c.title}>
                      {c.title}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-slate-400">
                    <span className="font-mono text-slate-200">{money(c.price, c.currency)}</span>
                    {c.rating !== null && <span>★ {c.rating}</span>}
                    <span className="ml-auto">
                      <Sparkline points={c.history} />
                    </span>
                  </div>
                  {c.score !== null && (
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10" role="meter" aria-label={`Score ${c.score} of 100`} aria-valuenow={c.score} aria-valuemin={0} aria-valuemax={100}>
                      <motion.div className="h-full rounded-full bg-[#ff3df0]" initial={{ width: 0 }} animate={{ width: `${c.score}%` }} transition={{ duration: 0.6 }} />
                    </div>
                  )}
                  <div className="mt-1 truncate text-[10px] text-slate-500">
                    {c.missing.length ? `missing ${c.missing.join(", ")}` : c.withinBudget === false ? "over budget" : c.pros[0] ?? (c.score === null ? "comparing…" : "")}
                  </div>
                </div>
              </div>
            </motion.li>
          );
        })}
      </ol>
      {view.rejected.length > 0 && (
        <details className="mt-2 text-[11px] text-slate-500">
          <summary className="cursor-pointer">Rejected ({view.rejected.length})</summary>
          <ul className="mt-1 list-disc pl-5">
            {view.rejected.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="mt-2 text-[11px] text-slate-500">
        {view.budget !== null ? `Budget ${money(view.budget, view.currency)}. ` : ""}
        {view.notice} Nothing is bought: you buy from the shop yourself.
      </p>
    </div>
  );
}
