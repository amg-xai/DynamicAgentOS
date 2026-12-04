// Live agents: every agent of the missions in play, working in front of you. Steps come from the
// event log, model text streams as it is written (and is shown as rejected if validation fails),
// and results land on the cards. Nothing here is simulated.
import { Play, Workflow } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Mission } from "@/api";
import CountUp from "@/components/rb/CountUp";
import { FocusLines, InkSky, Plume, SpeedLines, Stamp, Walker } from "@/components/Comic";
import "@/components/comic.css";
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
import { usePerf } from "@/lib/perf";

const RECENT_MS = 20 * 60_000;
const MAX_WATCH = 5;

function watchList(missions: Mission[], now: number): Mission[] {
  return missions
    .filter((m) => m.status === "RUNNING" || now - Date.parse(m.updated_at) < RECENT_MS || (m.status === "PENDING" && now - Date.parse(m.created_at) < RECENT_MS))
    .sort((a, b) => Number(b.status === "RUNNING") - Number(a.status === "RUNNING") || b.updated_at.localeCompare(a.updated_at))
    .slice(0, MAX_WATCH);
}

function Stat({ label, value, hot }: { label: string; value: number; hot?: boolean }) {
  return (
    <div className="cm-stat" data-hot={(hot && value > 0) || undefined}>
      <small>{label}</small>
      <b>
        <CountUp to={value} duration={0.6} />
      </b>
    </div>
  );
}

const TITLE = ["Agents", " at ", "work"];
const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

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

  const { lite } = usePerf();
  const reduce = useReducedMotion();
  const still = lite || !!reduce;
  // The cloud rises as the page scrolls, wiping the night sky to a white page.
  const heroRef = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: heroRef, offset: ["start start", "end start"] });
  const plumeY = useTransform(scrollYProgress, [0, 1], ["0%", "-45%"]);
  const plumeScale = useTransform(scrollYProgress, [0, 1], [1, 1.35]);

  return (
    <div className="cm-screen" data-still={still || undefined}>
      <section className="cm-hero" ref={heroRef}>
        <InkSky />
        <header className="cm-top">
          <div className="cm-mast">
            <Stamp />
            <span>
              <b>AgentOS</b>
              Live wall
            </span>
          </div>
          <nav className="cm-tabs" aria-label="Sections">
            <button type="button" onClick={() => jump("cm-agents")}>Agents</button>
            <button type="button" onClick={() => jump("cm-activity")}>Activity</button>
          </nav>
        </header>
        <div className="cm-title">
          <small>LIVE</small>
          <h1 aria-label="Agents at work">
            {TITLE.map((w, i) => (
              <motion.span
                key={w}
                aria-hidden
                initial={still ? false : { opacity: 0, y: 24, filter: "blur(10px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ delay: 0.2 + i * 0.25, duration: 0.8, ease: "easeOut" }}
              >
                {w === "work" ? <i>{w}</i> : w}
              </motion.span>
            ))}
          </h1>
          <div className="cm-onair" data-on={busy || undefined}>
            <i /> {busy ? "On air: agents working" : "Quiet: nobody working"}
          </div>
        </div>
        <motion.div
          className="cm-plume"
          initial={still ? false : { y: "55%" }}
          animate={{ y: "0%" }}
          transition={{ duration: 1.8, ease: [0.2, 0.7, 0.2, 1], delay: 0.3 }}
        >
          <motion.div style={still ? undefined : { y: plumeY, scale: plumeScale, transformOrigin: "50% 100%" }} className="h-full">
            <Plume />
          </motion.div>
        </motion.div>
      </section>

      <section className="cm-page">
        <SpeedLines />
        <div className="cm-opening">
          <div className="cm-walk">
            <p className="cm-caption">
              Across a wall of running tasks, each agent works on in the open.
            </p>
            <Walker />
          </div>
          <div className="cm-lede">
            <p className="cm-caption">
              Every step below is a logged event or text a model is writing right now. Nothing is simulated.
            </p>
            <div className="cm-stats">
              <Stat label="Working" value={sum.working} />
              <Stat label="Waiting for you" value={sum.waiting} hot />
              <Stat label="Tool calls" value={sum.toolCalls} />
              <Stat label="Words written" value={sum.words} />
            </div>
          </div>
        </div>

        {watch.length > 0 && (
          <div>
            <div className="cm-label">
              <h2>Missions in play</h2>
              <hr />
            </div>
            <div className="cm-insets" aria-label="Missions in play">
              {watch.map((m) => {
                const done = m.tasks.filter((t) => t.status === "COMPLETED" || t.status === "WAITING_APPROVAL").length;
                const accent = lookOf(m.role_id).color;
                return (
                  <div key={m.id} className="cm-inset" style={{ ["--accent" as string]: accent }}>
                    <span className="cm-inset-swatch" />
                    <div className="min-w-0 flex-1">
                      <div className="cm-inset-goal" title={m.goal}>{m.goal}</div>
                      <div className="cm-bar" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={m.tasks.length} aria-label={`${m.goal}: ${done} of ${m.tasks.length} steps`}>
                        <motion.div animate={{ width: `${(done / Math.max(m.tasks.length, 1)) * 100}%` }} transition={{ duration: 0.6 }} />
                      </div>
                      <div className="cm-meta">
                        {m.status.toLowerCase().replaceAll("_", " ")} · {done}/{m.tasks.length}
                      </div>
                    </div>
                    {m.status === "PENDING" ? (
                      <button type="button" className="cm-btn" disabled={running !== null} onClick={() => void run(m)}>
                        <Play size={12} /> {running === m.id ? "Running…" : "Run"}
                      </button>
                    ) : (
                      <button type="button" onClick={() => go("missions", m.id)} className="cm-btn cm-btn-ghost" aria-label={`Open the flow of ${m.goal}`} title="Open its flow">
                        <Workflow size={14} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {error && <p className="cm-caption" data-alert>{error}</p>}

        <div>
          <div className="cm-label" id="cm-agents">
            <h2>Agents at the wall</h2>
            <hr />
          </div>
          <div className="cm-wall">
            {runs.length === 0 ? (
              <div className="cm-panel">
                <div className="cm-panel-name">Nothing in play</div>
                <p className="text-sm leading-relaxed">
                  No mission is running or was active in the last 20 minutes. Start one from{" "}
                  <button type="button" className="font-semibold text-[#e2581c] underline" onClick={() => go("command")}>Command</button>; planned missions appear here with a Run button.
                </p>
              </div>
            ) : (
              <motion.div layout className="cm-panels" aria-label="Agents">
                <AnimatePresence mode="popLayout">
                  {runs.map((r) => (
                    <div key={`${r.mission.id}:${r.task.id}`} id={`agent-${r.agentId}`} className="pt-3">
                      <AgentCard run={r} agent={agents.get(r.agentId)} now={now} spotlight={spotlight === r} />
                    </div>
                  ))}
                </AnimatePresence>
              </motion.div>
            )}
            <div className="cm-black theme-dark self-start" id="cm-activity">
              <div className="cm-panel-name">Live activity</div>
              <ActivityFeed
                items={feed}
                roleOf={(id) => agents.get(id)?.role ?? ""}
                onAgent={(id) => document.getElementById(`agent-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
              />
            </div>
          </div>
        </div>
      </section>

      <footer className="cm-end">
        <FocusLines count={60} />
        <div>
          <b>To be continued…</b>
          <p className="cm-caption">The wall updates by itself as the agents work.</p>
        </div>
      </footer>
      <div className="sr-only" role="status" aria-live="polite">
        {sum.working ? `${sum.working} agent${sum.working === 1 ? "" : "s"} working` : "No agent working"}
        {sum.waiting ? `, ${sum.waiting} waiting for you` : ""}
      </div>
    </div>
  );
}
