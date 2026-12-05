// A small checklist while the cart bot adds your approved items, then one line: check out.
import { useEffect } from "react";
import { dismissCartRun, loadCartBot, useCartRun, watchCartRuns, type CartBotItem } from "@/lib/cartBot";

const STORE: Record<string, string> = { blinkit: "Blinkit", zepto: "Zepto", amazon_in: "Amazon" };
const MARK: Record<CartBotItem["status"], string> = { waiting: "○", adding: "…", added: "✓", not_found: "✕", failed: "✕", skipped: "–" };

export default function CartBotPanel() {
  const run = useCartRun();
  useEffect(() => void loadCartBot(), []); // whether approving fills a cart, asked once at start
  useEffect(() => watchCartRuns(), []); // runs a phone approval started show here too
  if (!run) return null;
  const store = STORE[run.site] ?? "your store";
  const added = run.items.filter((i) => i.status === "added").length;
  const finished = run.state === "done" || run.state === "failed";
  return (
    <div role="status" aria-live="polite" className="fixed bottom-24 left-4 z-50 w-80 rounded-2xl border border-white/10 bg-panel/95 p-4 text-sm shadow-2xl backdrop-blur">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-white">
          {run.state === "done" ? `Your ${store} cart is ready` : run.state === "failed" ? "Cart not filled" : `Filling your ${store} cart`}
          {run.items.length > 0 && <span className="ml-2 font-mono text-xs text-slate-400">{added}/{run.items.length}</span>}
        </span>
        {finished && (
          <button type="button" onClick={dismissCartRun} className="text-slate-400 hover:text-white" aria-label="Close">
            ✕
          </button>
        )}
      </div>
      {run.items.length > 0 && (
        <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
          {run.items.map((i) => (
            <li key={i.name} className={`flex gap-2 ${i.status === "added" ? "text-emerald-300" : i.status === "not_found" || i.status === "failed" ? "text-amber" : "text-slate-300"}`} title={i.detail}>
              <span className="w-3 font-mono">{MARK[i.status]}</span>
              {i.link && i.status !== "added" && finished ? (
                <a href={i.link} target="_blank" rel="noreferrer" className="truncate underline hover:text-white">
                  {i.name} ↗
                </a>
              ) : (
                <span className="truncate">{i.name}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className={`mt-2 text-xs ${run.state === "waiting_for_you" ? "text-amber" : "text-slate-400"}`}>{run.message}</p>
    </div>
  );
}
