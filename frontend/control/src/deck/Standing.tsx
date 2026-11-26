// Standing missions on the deck: when each runs next, how its last run ended, how much of its
// tool budget the last run used, and real pause / kill controls.
import { useState } from "react";
import { api } from "@/api";
import { useApi } from "@/lib/hooks";
import { go } from "@/lib/router";
import { Button } from "@/ui";
import { accentOf } from "./palette";
import { duration } from "./time";

function when(iso: string | null | undefined, now: number): string {
  if (!iso) return "on its event only";
  const s = (new Date(iso).getTime() - now) / 1000;
  return s <= 1 ? "due now" : `in ${duration(s)}`;
}

export default function StandingPanel({ now }: { now: number }) {
  const list = useApi(() => api.standing(), [], 10_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = list.data?.items ?? [];

  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await run();
      await list.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (list.error) return <p className="text-xs text-rose-300">Could not load standing missions: {list.error}</p>;
  if (!items.length)
    return (
      <p className="text-xs text-slate-500">
        No standing missions.{" "}
        <button type="button" className="text-cyan underline" onClick={() => go("autopilot")}>
          Set one up
        </button>
      </p>
    );

  return (
    <div>
      <ul className="space-y-3">
        {items.map(({ standing: s, running, next_run_at, last_run_tool_calls }) => {
          const max = s.budget?.max_tool_calls;
          const used = last_run_tool_calls ?? null;
          return (
            <li key={s.id} className="rounded-lg border border-white/5 bg-white/[0.02] p-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: accentOf(s.role_id) }} />
                <span className="min-w-0 flex-1 truncate font-semibold text-slate-200">{s.name}</span>
                <span className={running ? "text-violet" : s.enabled ? "text-emerald-300" : "text-slate-500"}>{running ? "running" : s.enabled ? "on" : "paused"}</span>
              </div>
              <dl className="mt-1.5 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-0.5 text-slate-400">
                <dt className="text-slate-500">Next run</dt>
                <dd>{s.enabled ? when(next_run_at, now) : "paused"}</dd>
                <dt className="text-slate-500">Last result</dt>
                <dd className="truncate" title={s.last_error ?? s.last_outcome ?? ""}>
                  {s.last_run_at ? `${(s.last_outcome ?? "—").toLowerCase().replaceAll("_", " ")}${s.last_error ? ` · ${s.last_error}` : ""}` : "never run"}
                </dd>
                <dt className="text-slate-500">Budget used</dt>
                <dd>
                  {used === null ? "—" : max ? (
                    <span className="inline-flex items-center gap-2">
                      <span className="inline-block h-1.5 w-16 overflow-hidden rounded-full bg-white/10" role="meter" aria-valuenow={used} aria-valuemin={0} aria-valuemax={max} aria-label="Tool calls used in the last run">
                        <span className="block h-full rounded-full" style={{ width: `${Math.min(100, (used / max) * 100)}%`, background: used >= max ? "#f43f5e" : "#3df5ff" }} />
                      </span>
                      {used} / {max} tool calls
                    </span>
                  ) : (
                    `${used} tool call${used === 1 ? "" : "s"}`
                  )}
                </dd>
              </dl>
              <div className="mt-2 flex gap-2">
                <Button className="px-2 py-0.5 text-[11px]" disabled={busy === s.id} onClick={() => void act(s.id, () => api.toggleStanding(s.id, !s.enabled))}>
                  {s.enabled ? "Pause" : "Resume"}
                </Button>
                {running && (
                  <Button className="px-2 py-0.5 text-[11px]" disabled={busy === s.id} onClick={() => void act(s.id, () => api.killStanding(s.id))} title="Cancel the run now and pause this standing mission">
                    Kill
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}
    </div>
  );
}
