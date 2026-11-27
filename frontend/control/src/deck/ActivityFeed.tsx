import { useState } from "react";
import { accentOf } from "./palette";
import { FILTERS, type FeedItem, type FeedKind } from "./activity";

const TONE: Record<FeedItem["tone"], string> = { info: "#94a3b8", ok: "#34d399", warn: "#ffb020", bad: "#f43f5e" };
const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function ActivityFeed({ items, roleOf, onAgent }: { items: FeedItem[]; roleOf: (agentId: string) => string; onAgent: (agentId: string) => void }) {
  const [filter, setFilter] = useState<"all" | FeedKind>("all");
  const shown = filter === "all" ? items : items.filter((i) => i.kind === filter);
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Filter activity">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={`rounded-md px-2 py-0.5 text-[11px] ${filter === f.id ? "bg-white/15 text-white" : "text-slate-400 hover:bg-white/5"}`}>
            {f.label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="text-xs text-slate-500">Nothing yet. Activity from running missions (or the demo) appears here.</p>
      ) : (
        <ol className="max-h-80 space-y-1 overflow-y-auto pr-1" aria-label="Activity, newest first">
          {shown.map((i) => (
            <li key={i.id} className="flex gap-2 text-[11px] leading-snug">
              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TONE[i.tone] }} />
              <span className="min-w-0 flex-1">
                <button type="button" className="font-mono hover:underline" style={{ color: accentOf(roleOf(i.agentId)) }} onClick={() => onAgent(i.agentId)}>
                  {i.agentId}
                </button>{" "}
                <span className="text-slate-300">{i.text}</span>
                {i.demo && <span className="ml-1 font-mono text-[9px] text-amber">DEMO</span>}
              </span>
              <time className="shrink-0 font-mono text-[10px] text-slate-600">{TIME.format(i.at)}</time>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
