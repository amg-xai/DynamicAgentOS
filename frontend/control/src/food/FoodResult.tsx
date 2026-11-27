// Food result: which store won and why (score breakdown), then a guided shopping run on it:
// one tap opens the next item already searched, copies its quantity, and ticks it off.
import { Check, Copy, Crown, ExternalLink, ShoppingBasket, Star } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import type { Mission, Site } from "@/api";
import { Button, Mono } from "@/ui";
import { cartOf, loadRun, safeStoreUrl, saveRun, type CartLineView } from "./shopping";

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
const money = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export function StoreComparison({ mission, sites }: { mission: Mission; sites: Site[] }) {
  const cart = cartOf(mission);
  const rows = cart.comparison ?? [];
  if (!rows.length) return null;
  const name = (id: string) => sites.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/5">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-slate-400">
        <ShoppingBasket size={13} /> Best store for this list
      </div>
      <ol className="space-y-1.5">
        {rows.map((r, i) => (
          <motion.li key={r.site} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.06 }} className={`grid grid-cols-[1.2rem_7.5rem_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 text-xs ${i === 0 ? "bg-amber/10 ring-1 ring-amber/40" : ""}`}>
            <span className="text-slate-500">{i === 0 ? <Crown size={13} className="text-amber" aria-label="Chosen" /> : i + 1}</span>
            <span className={`truncate font-semibold ${i === 0 ? "text-white" : "text-slate-300"}`}>{name(r.site)}</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-white/10" role="meter" aria-valuenow={Math.round(r.score * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`${name(r.site)} score`}>
              <motion.span className="block h-full rounded-full bg-amber" initial={{ width: 0 }} animate={{ width: `${r.score * 100}%` }} transition={{ duration: 0.7, delay: i * 0.06 }} />
            </span>
            <span className="flex flex-wrap justify-end gap-x-3 font-mono text-[10px] text-slate-400">
              <span>{r.priced}/{r.needed} priced{r.priced ? ` · ${money(r.total)}` : ""}</span>
              {r.price_index && <span>{r.price_index === 1 ? "cheapest" : `+${Math.round((r.price_index - 1) * 100)}%`}</span>}
              {r.rating !== null && (
                <span className="inline-flex items-center gap-0.5">
                  <Star size={10} className="fill-amber text-amber" /> {r.rating.toFixed(1)} · {compact.format(r.ratings ?? 0)}
                </span>
              )}
              {!r.searchable && <span className="text-slate-500">no search link</span>}
            </span>
          </motion.li>
        ))}
      </ol>
      <p className="mt-2 text-[11px] text-slate-500">
        Score: 40% price, 25% items found, 20% app rating, 15% how many people rate it (Google Play, dated in the site list). Prices come from web search results for each store; their pages are never opened.
        {cart.data_source === "fixture" ? " These prices are offline samples, not real." : ""}
      </p>
    </div>
  );
}

export function ShoppingRun({ mission, sites, highlight }: { mission: Mission; sites: Site[]; highlight: boolean }) {
  const cart = cartOf(mission);
  const lines = cart.lines ?? [];
  const store = sites.find((s) => s.id === cart.site)?.name ?? cart.site ?? "your store";
  const [run, setRun] = useState(() => loadRun(mission.id));
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => saveRun(mission.id, run), [mission.id, run]);
  const key = (l: CartLineView) => l.name ?? l.display;
  const done = lines.filter((l) => run[key(l)] === "got").length;
  const next = lines.find((l) => !run[key(l)]) ?? lines.find((l) => run[key(l)] !== "got");

  const open = (line: CartLineView) => {
    const url = safeStoreUrl(line.handoff_url);
    if (!url) return;
    window.open(url, "_blank", "noopener,noreferrer");
    const qty = `${line.quantity} ${line.unit} ${line.display}`;
    void navigator.clipboard?.writeText(qty).then(() => setCopied(key(line)), () => undefined);
    setRun((r) => ({ ...r, [key(line)]: r[key(line)] === "got" ? "got" : "opened" }));
  };

  if (!lines.length) return <div className="text-sm text-slate-500">Nothing to buy: you have everything this dish needs.</div>;
  return (
    <div className={`rounded-xl p-3 ring-1 ${highlight ? "bg-amber/[0.06] ring-amber/40" : "bg-white/[0.03] ring-white/5"}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-white">Shopping run on {store}</div>
          <div className="text-[11px] text-slate-500">Each tap opens {store} with that item already searched and copies its quantity. You add to cart and check out yourself.</div>
        </div>
        {next && (
          <Button variant="primary" className="px-4 py-2 text-xs" onClick={() => open(next)}>
            {done === 0 && !Object.keys(run).length ? `Start on ${store}` : `Next: ${next.display}`} <ExternalLink size={12} />
          </Button>
        )}
      </div>
      <div className="my-3 h-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={lines.length} aria-label="Items got">
        <motion.div className="h-full rounded-full bg-emerald-400" animate={{ width: `${(done / lines.length) * 100}%` }} />
      </div>
      <ul className="divide-y divide-white/5">
        {lines.map((line) => {
          const state = run[key(line)];
          return (
            <li key={line.handoff_url} className="flex flex-wrap items-center gap-3 py-2 text-sm">
              <button
                type="button"
                onClick={() => setRun((r) => ({ ...r, [key(line)]: state === "got" ? "opened" : "got" }))}
                className={`grid h-5 w-5 shrink-0 place-items-center rounded-md ring-1 ${state === "got" ? "bg-emerald-400 text-void ring-emerald-400" : "ring-white/20 hover:ring-white/50"}`}
                aria-label={`${line.display}: ${state === "got" ? "got it" : "not yet"}`}
                aria-pressed={state === "got"}
              >
                {state === "got" && <Check size={13} />}
              </button>
              <span className={`min-w-0 flex-1 ${state === "got" ? "text-slate-500 line-through" : "text-slate-200"}`}>
                {line.display} <Mono>{line.quantity} {line.unit}</Mono>
                {line.price !== null && <span className="ml-2 text-xs text-slate-500">≈ {money(line.price)}</span>}
              </span>
              {copied === key(line) && (
                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300">
                  <Copy size={10} /> quantity copied
                </span>
              )}
              <button type="button" onClick={() => open(line)} className="rounded-lg bg-amber px-2.5 py-1 text-xs font-bold text-void hover:bg-white">
                {line.searched ? `Open on ${store}` : `Open ${store}`} ↗
              </button>
            </li>
          );
        })}
      </ul>
      {done === lines.length && <p className="mt-2 text-xs text-emerald-300">All items ticked. Check out on {store} when you are ready.</p>}
    </div>
  );
}
