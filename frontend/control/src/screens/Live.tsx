// Live agents: every agent of the missions in play, working in front of you. Steps come from the
// event log, model text streams as it is written (and is shown as rejected if validation fails),
// and results land on the cards. Nothing here is simulated.
import { Play, Radio, Workflow } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type Mission } from "@/api";
import CountUp from "@/components/rb/CountUp";
import ShinyText from "@/components/rb/ShinyText";
import { pushFeed, type FeedItem } from "@/deck/activity";
import ActivityFeed from "@/deck/ActivityFeed";
import { toDeckEvent } from "@/deck/reducer";
import { useDeck } from "@/lib/deck";
import { useApi } from "@/lib/hooks";
import { go } from "@/lib/router";
import AgentCard from "@/live/AgentCard";
import { runsOf, totals, wallOrder } from "@/live/model";
import { useLive } from "@/live/useLive";
import { lookOf } from "@/roles";
import { Button, Panel } from "@/ui";
import KineticText from "@/components/KineticText";

const RECENT_MS = 20 * 60_000;
const MAX_WATCH = 5;

function watchList(missions: Mission[], now: number): Mission[] {
  return missions
    .filter((m) => m.status === "RUNNING" || now - Date.parse(m.updated_at) < RECENT_MS || (m.status === "PENDING" && now - Date.parse(m.created_at) < RECENT_MS))
    .sort((a, b) => Number(b.status === "RUNNING") - Number(a.status === "RUNNING") || b.updated_at.localeCompare(a.updated_at))
    .slice(0, MAX_WATCH);
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="glass rounded-2xl px-4 py-3">
      <div className="font-mono text-[10px] uppercase tracking-[0.25em] text-slate-400">{label}</div>
      <div className="mt-0.5 text-2xl font-bold" style={{ color }}>
        <CountUp to={value} duration={0.6} />
      </div>
    </div>
  );
}

export default function Live() {
  const deck = useDeck();
  const [now, setNow] = useState(() => Date.now());
  const watch = useMemo(() => watchList(deck.missions, now), [deck.missions, now]);
  const { live, follow } = useLive(watch);
  const agentsApi = useApi(() => api.agents(), []);
  const agents = useMemo(() => new Map((agentsApi.data ?? []).map((a) => [a.id, a])), [agentsApi.data]);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runs = useMemo(() => wallOrder(watch.flatMap((m) => runsOf(m, live[m.id])).filter((r) => r.status !== "CANCELLED")), [watch, live]);
  const busy = runs.some((r) => r.status === "RUNNING") || running !== null;
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), busy ? 1000 : 15_000);
    return () => window.clearInterval(id);
  }, [busy]);
  // Missions change status while they run; refresh the list quickly then.
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => deck.refresh(), 2000);
    return () => window.clearInterval(id);
  }, [busy, deck]);

  const sum = totals(runs);
  const spotlight = runs.find((r) => r.status === "RUNNING" && r.text?.state === "streaming") ?? runs.find((r) => r.status === "RUNNING");

  const feed = useMemo(() => {
    let items: FeedItem[] = [];
    for (const m of watch) {
      for (const e of live[m.id]?.events ?? []) {
        const event = toDeckEvent({ action: e.action, task: e.task_id, details: e.details }, m.tasks);
        if (event) items = pushFeed(items, event, Date.parse(e.timestamp), false);
      }
    }
    return items;
  }, [watch, live]);

  const run = useCallback(
    async (m: Mission) => {
      setRunning(m.id);
      setError(null);
      follow(m.id); // open the stream first, so nothing is missed
      try {
        await api.run(m);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setRunning(null);
        deck.refresh();
      }
    },
    [deck, follow],
  );

  return (
    <div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.35em] text-cyan-300">
            <Radio size={13} className={busy ? "animate-pulse" : ""} /> Live
          </div>
          <h1 className="type-hero mt-2 text-[clamp(2.4rem,5vw,4.6rem)]" data-ghost="LIVE">
            <KineticText text="Agents at " />
            <span className="type-glow">
              <KineticText text="work" delay={0.2} />
            </span>
          </h1>
          <p className="mt-2 max-w-xl text-sm">
            <ShinyText text="Every step below is a logged event or text a model is writing right now. Nothing is simulated." color="#94a3b8" shineColor="#ffffff" speed={3} />
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Working" value={sum.working} color="#8b5cf6" />
          <Stat label="Waiting for you" value={sum.waiting} color="#ffb020" />
          <Stat label="Tool calls" value={sum.toolCalls} color="#3df5ff" />
          <Stat label="Words written" value={sum.words} color="#34d399" />
        </div>
      </header>

      {watch.length > 0 && (
        <div className="mb-5 flex flex-wrap gap-2" aria-label="Missions in play">
          {watch.map((m) => {
            const done = m.tasks.filter((t) => t.status === "COMPLETED" || t.status === "WAITING_APPROVAL").length;
            const accent = lookOf(m.role_id).color;
            return (
              <div key={m.id} className="glass flex min-w-[15rem] max-w-sm flex-1 items-center gap-3 rounded-xl px-3 py-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: accent, boxShadow: `0 0 10px ${accent}` }} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-white" title={m.goal}>{m.goal}</div>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={m.tasks.length} aria-label={`${m.goal}: ${done} of ${m.tasks.length} steps`}>
                    <motion.div className="h-full rounded-full" style={{ background: accent }} animate={{ width: `${(done / Math.max(m.tasks.length, 1)) * 100}%` }} transition={{ duration: 0.6 }} />
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                    {m.status.toLowerCase().replaceAll("_", " ")} · {done}/{m.tasks.length}
                  </div>
                </div>
                {m.status === "PENDING" ? (
                  <Button variant="primary" className="px-2.5 py-1 text-xs" disabled={running !== null} onClick={() => void run(m)}>
                    <Play size={12} /> {running === m.id ? "Running…" : "Run"}
                  </Button>
                ) : (
                  <button type="button" onClick={() => go("missions", m.id)} className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white" aria-label={`Open the flow of ${m.goal}`} title="Open its flow">
                    <Workflow size={15} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="mb-4 rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-rose-300">{error}</p>}

      <div className="grid gap-6 xl:grid-cols-[1fr_20rem]">
        {runs.length === 0 ? (
          <Panel title="Nothing in play">
            <p className="text-sm text-slate-400">
              No mission is running or was active in the last 20 minutes. Start one from{" "}
              <button type="button" className="text-cyan-300 underline" onClick={() => go("command")}>Command</button>; planned missions appear here with a Run button.
            </p>
          </Panel>
        ) : (
          <motion.div layout className="grid content-start gap-4 md:grid-cols-2 2xl:grid-cols-3" aria-label="Agents">
            <AnimatePresence mode="popLayout">
              {runs.map((r) => (
                <div key={`${r.mission.id}:${r.task.id}`} id={`agent-${r.agentId}`}>
                  <AgentCard run={r} agent={agents.get(r.agentId)} now={now} spotlight={spotlight === r} />
                </div>
              ))}
            </AnimatePresence>
          </motion.div>
        )}
        <div className="space-y-4 xl:sticky xl:top-24 xl:self-start">
          <Panel title="Live activity">
            <ActivityFeed
              items={feed}
              roleOf={(id) => agents.get(id)?.role ?? ""}
              onAgent={(id) => document.getElementById(`agent-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
            />
          </Panel>
        </div>
      </div>
      <div className="sr-only" role="status" aria-live="polite">
        {sum.working ? `${sum.working} agent${sum.working === 1 ? "" : "s"} working` : "No agent working"}
        {sum.waiting ? `, ${sum.waiting} waiting for you` : ""}
      </div>
    </div>
  );
}
