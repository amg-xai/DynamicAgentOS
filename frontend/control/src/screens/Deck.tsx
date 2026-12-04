// Agent Command Deck. The 3D stage is decorative; every fact it shows is also in the HUD
// as text, real buttons and a polite live region. Agents, stations and the task graph are
// driven by real mission events (live stream + log), or by the labelled DEMO replay.
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { api, get, type ActionApproval, type AgentInfo, type Mission, type RouteDecision } from "@/api";
import { pushFeed, type FeedItem } from "@/deck/activity";
import ActivityFeed from "@/deck/ActivityFeed";
import AgentDrawer from "@/deck/AgentDrawer";
import { cueOf, useDeckSound } from "@/deck/sound";
import ApprovalCard, { type HeroItem } from "@/deck/ApprovalCard";
import { useMissionFeed } from "@/deck/feed";
import { useDeck } from "@/lib/deck";
import { useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { openGoal } from "@/lib/openGoal";
import { effectiveStatus } from "@/deck/agents3d";
import Deck2D from "@/deck/Deck2D";
import { DEMO_GOALS, DEMO_RECORDED_AT, useDemoPlayer } from "@/deck/demo";
import { accentOf, type CoreState } from "@/deck/palette";
import { debugEnabled, initialTier, useDeckMode, usePageVisible, useReducedMotion, type Tier } from "@/deck/quality";
import { EMPTY, reduce, type AgentStatus, type DeckEvent, type DeckLive } from "@/deck/reducer";
import type { DebugStats } from "@/deck/scene";
import { useDeckSummary } from "@/deck/state";
import { STATIONS, stationMode } from "@/deck/stations";
import StandingPanel from "@/deck/Standing";
import { DemoShowcase, LiveShowcase, SHOWCASE_TITLE } from "@/deck/showcase/Showcase";
import { isShowcaseRole } from "@/deck/showcase/views";
import Timeline, { RingTimer, stepText } from "@/deck/Timeline";
import { Cloud, Galleon, Sea } from "@/components/Galleon";
import "@/components/saltwake.css";

const DeckScene = lazy(() => import("@/deck/scene"));

/** Any 3D failure (shader, context, driver) falls back to the 2D deck, never a blank stage. */
class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  idle: "idle",
  queued: "queued",
  thinking: "thinking",
  using_tool: "using a tool",
  waiting_approval: "waiting for you",
  done: "done",
  failed: "failed",
};
const STATUS_DOT: Record<AgentStatus, string> = {
  idle: "#475569",
  queued: "#64748b",
  thinking: "#8b5cf6",
  using_tool: "#3df5ff",
  waiting_approval: "#ffb020",
  done: "#34d399",
  failed: "#f43f5e",
};

function ModeBadges({ modes }: { modes: { offline: number; free: number; live: number } }) {
  const items = [
    { key: "offline", label: "OFFLINE", color: "#5b5446", n: modes.offline },
    { key: "free", label: "FREE", color: "#2c5f6e", n: modes.free },
    { key: "live", label: "LIVE", color: "#a9452a", n: modes.live },
  ].filter((m) => m.n > 0);
  return (
    <div className="sw-modes" aria-label="Provider modes">
      {items.map((m) => (
        <span key={m.key} className="sw-mode" style={{ color: m.color }} title={`${m.n} provider${m.n === 1 ? "" : "s"} in ${m.label.toLowerCase()} mode`}>
          {m.label} {m.n}
        </span>
      ))}
    </div>
  );
}

type Action =
  | { type: "event"; event: DeckEvent; name: (id: string) => string; at?: number; quiet?: boolean }
  | { type: "reset" };

function liveReducer(state: DeckLive, action: Action): DeckLive {
  return action.type === "reset" ? EMPTY : reduce(state, action.event, action.at ?? Date.now(), action.name, action.quiet);
}

const FRESH_MS = 30_000;
const DAY_MS = 86_400_000;

/** Missions worth showing: running, waiting for you (last day), plus the one in focus. */
function watchList(missions: Mission[], focusId: string | null): Mission[] {
  const now = Date.now();
  const picked = missions.filter(
    (m) => m.id === focusId || m.status === "RUNNING" || (m.status === "WAITING_APPROVAL" && now - new Date(m.updated_at).getTime() < DAY_MS),
  );
  return picked.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 6);
}

function autoFocus(missions: Mission[]): Mission | undefined {
  const recent = [...missions].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return recent.find((m) => m.status === "RUNNING") ?? recent.find((m) => m.status === "WAITING_APPROVAL") ?? recent[0];
}

/** The core while a replay runs: what the agents are doing right now. */
function coreFromLive(live: DeckLive): CoreState | null {
  const now = Date.now();
  const states = Object.values(live.agents).map((a) => effectiveStatus(a.status, a.since, now));
  if (!states.length) return null;
  if (states.includes("failed")) return "error";
  if (states.some((s) => s === "thinking" || s === "using_tool")) return "thinking";
  if (states.includes("done")) return "done";
  return null;
}

const NAV = [
  ["sw-stage", "Voyage"],
  ["sw-chart", "Charts"],
  ["sw-crew", "Crew"],
  ["sw-log", "Log"],
] as const;

/** The engine's state, as the star on the main flag and the dots that echo it. */
const STAR: Record<CoreState, string> = { idle: "#f1e4c4", thinking: "#c4a5ff", error: "#ff7a5c", done: "#a6e38a" };

const SEA_BACK = [
  { y: 40, amp: 10, wl: 300, fill: "#e4d9bf", speed: 26 },
  { y: 78, amp: 12, wl: 400, fill: "#ddd0b3", speed: 20 },
];
const SEA_FRONT = [
  { y: 60, amp: 12, wl: 300, fill: "#e6dcc3", speed: 16 },
  { y: 110, amp: 10, wl: 240, fill: "#ded2b6", speed: 12 },
  { y: 150, amp: 8, wl: 200, fill: "#e8dfc8", speed: 9 },
];
const SEA_FOOT = [
  { y: 50, amp: 10, wl: 300, fill: "#e4d9bf", speed: 22 },
  { y: 100, amp: 10, wl: 240, fill: "#ddd0b3", speed: 15 },
  { y: 145, amp: 8, wl: 200, fill: "#e6dcc3", speed: 10 },
];

function AnchorMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="5" r="2.2" />
      <path d="M12 7.2V21M7 11h10M4 14q.5 6.5 8 7q7.5-.5 8-7" />
    </svg>
  );
}

function Card({ title, kicker, id, children }: { title: string; kicker?: string; id?: string; children: ReactNode }) {
  return (
    <section className="sw-card theme-dark" id={id}>
      <header className="sw-card-head">
        <h3 title={title}>{title}</h3>
        {kicker && <small>{kicker}</small>}
      </header>
      {children}
    </section>
  );
}

export default function Deck() {
  const deck = useDeck();
  const { lite } = usePerf();
  const summary = useDeckSummary(deck);
  const [mode, setMode, hasWebgl] = useDeckMode();
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const [tier, setTier] = useState<Tier>(initialTier);
  const [lost, setLost] = useState(false);
  const [stats, setStats] = useState<DebugStats | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [, tick] = useState(0);
  const debug = debugEnabled();
  const agentsApi = useApi(() => api.agents(), []);
  const agents: AgentInfo[] = useMemo(() => agentsApi.data ?? [], [agentsApi.data]);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const roleName = useCallback((role: string) => deck.roles.find((r) => r.id === role)?.name.split(" (")[0] ?? role, [deck.roles]);
  const agentName = useCallback((id: string) => {
    const a = byId.get(id);
    return a ? `${roleName(a.role)}'s ${a.id}` : id;
  }, [byId, roleName]);

  const [live, dispatch] = useReducer(liveReducer, EMPTY);
  const [activity, setActivity] = useState<FeedItem[]>([]);
  const sound = useDeckSound();
  const { play } = sound;
  const record = useCallback(
    (event: DeckEvent, at: number, quiet: boolean, demoRun: boolean) => {
      dispatch({ type: "event", event, name: agentName, at, quiet });
      setActivity((items) => pushFeed(items, event, at, demoRun));
      const cue = quiet ? null : cueOf(event.action, event.details);
      if (cue) play(cue);
    },
    [agentName, play],
  );
  const demo = useDemoPlayer(
    useCallback((event: DeckEvent) => record(event, Date.now(), false, true), [record]),
    useCallback(() => {
      dispatch({ type: "reset" });
      setActivity([]);
    }, []),
  );
  // Re-render twice a second while a replay runs so decays (done -> idle) show in the HUD.
  useEffect(() => {
    if (!demo.playing) return;
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [demo.playing]);

  // ---------------------------------------------------------------- live wiring
  const [chosen, setChosen] = useState<string | null>(null);
  const focus = deck.missions.find((m) => m.id === chosen) ?? autoFocus(deck.missions);
  const watch = useMemo(() => watchList(deck.missions, focus?.id ?? null), [deck.missions, focus?.id]);
  const feed = useMissionFeed(
    watch,
    useCallback((event: DeckEvent, at: number, quiet: boolean) => record(event, at, quiet, false), [record]),
    !demo.playing,
  );
  // After a demo, reload the real logs so the deck shows reality again.
  const [wasPlaying, setWasPlaying] = useState(false);
  useEffect(() => {
    if (demo.playing) setWasPlaying(true);
    else if (wasPlaying) {
      setWasPlaying(false);
      dispatch({ type: "reset" });
      setActivity([]);
      feed.reset();
    }
  }, [demo.playing, wasPlaying, feed]);

  // Unfold the focused mission's graph node by node (instant under reduced motion).
  const [revealed, setRevealed] = useState(0);
  const taskCount = focus?.tasks.length ?? 0;
  useEffect(() => {
    if (reduced) {
      setRevealed(taskCount);
      return;
    }
    setRevealed(0);
    let n = 0;
    const id = window.setInterval(() => {
      n += 1;
      setRevealed(n);
      if (n >= taskCount) window.clearInterval(id);
    }, 260);
    return () => window.clearInterval(id);
  }, [focus?.id, taskCount, reduced]);
  const unfolding = revealed < taskCount;
  const fresh = focus ? Date.now() - new Date(focus.created_at).getTime() < FRESH_MS : false;

  // What the focused mission is waiting for: result reviews and staged actions.
  const pending = useApi(
    async () => {
      if (!focus) return { approvals: [], actions: [] as ActionApproval[], all: [] as ActionApproval[] };
      const [approvals, all] = await Promise.all([api.approvals(focus.id), get<ActionApproval[]>(`/actions?mission_id=${focus.id}`)]);
      return { approvals: approvals.filter((a) => a.status === "PENDING"), actions: all.filter((a) => a.status === "PENDING"), all };
    },
    [focus?.id, focus?.version],
    8000,
  );
  const heroItems: HeroItem[] = focus
    ? [
        ...(pending.data?.approvals ?? []).map((approval) => ({
          kind: "result" as const,
          approval,
          mission: focus,
          agentId: focus.tasks.find((t) => t.id === approval.task_id)?.agent_id ?? approval.task_id,
        })),
        ...(pending.data?.actions ?? []).map((action) => ({ kind: "action" as const, action, mission: focus, agentId: action.agent_id })),
      ]
    : [];
  const [hero, setHero] = useState<HeroItem | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  // Cinematic start: the core charges while the goal is routed, then the role's form opens
  // with the goal filled in (each role asks for its own details before a mission exists).
  const [goal, setGoal] = useState("");
  const [routing, setRouting] = useState<{ state: "routing" | "routed" | "error"; text: string; decision?: RouteDecision } | null>(null);
  const startGoal = async () => {
    const text = goal.trim();
    if (!text || routing?.state === "routing") return;
    setRouting({ state: "routing", text: "Routing your goal…" });
    try {
      const [decision] = await Promise.all([api.route(text), new Promise((r) => window.setTimeout(r, reduced ? 0 : 900))]);
      const understood = decision.intent ? `${decision.intent}: ` : "";
      setRouting({ state: "routed", text: `${understood}${decision.role_name} takes this. Opening…`, decision });
      await new Promise((r) => window.setTimeout(r, reduced ? 300 : 1100));
      setRouting({ state: "routed", text: await openGoal(decision, text), decision });
    } catch (e) {
      setRouting({ state: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };

  // Progress and ETA for the focused mission: fast while it runs, slow otherwise.
  const running = focus?.status === "RUNNING";
  const progressApi = useApi(async () => (focus ? api.progress(focus.id) : null), [focus?.id, focus?.version], running ? 2000 : 15000);
  const progress = progressApi.data && progressApi.data.mission_id === focus?.id ? progressApi.data : null;
  // A one-second clock for the countdown and ring timers (only while something is running).
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), running ? 1000 : 10_000);
    return () => window.clearInterval(id);
  }, [running]);

  const replayCore = demo.playing ? coreFromLive(live) : unfolding && fresh ? "thinking" : coreFromLive(live);
  const charging = routing?.state === "routing" || routing?.state === "routed";
  const core: CoreState = charging ? "thinking" : (replayCore ?? summary.core);
  const agentsNow = `agents ${replayCore === "thinking" ? "working" : replayCore}`;
  const coreReason = charging && routing ? routing.text : replayCore ? (demo.playing ? `DEMO replay: ${agentsNow}` : `Replaying the latest run: ${agentsNow}`) : summary.reason;
  const modes = useMemo(() => Object.fromEntries(STATIONS.map((s) => [s.id, stationMode(s, deck.health)])), [deck.health]);

  const why = !hasWebgl
    ? "WebGL is not available: showing the 2D deck"
    : lost
      ? "The 3D view lost its graphics context: showing the 2D deck"
      : lite
        ? "Performance mode is on: showing the 2D deck"
        : mode === "2d"
          ? "2D mode"
          : null;
  const show3d = !why;
  const fallback = <Deck2D core={core} note={why ?? "3D view failed: showing the 2D deck"} />;
  const hovered = hover ? byId.get(hover.id) : undefined;
  const hoveredLive = hover ? live.agents[hover.id] : undefined;
  const now = Date.now();
  const active = agents
    .map((a) => ({ agent: a, state: live.agents[a.id], status: effectiveStatus(live.agents[a.id]?.status, live.agents[a.id]?.since ?? 0, now) }))
    .filter((x) => x.status !== "idle");

  const still = lite || reduced;
  const toggleDemo = () => (demo.playing ? demo.stop() : demo.play());
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <div className="sw-screen" data-still={still || undefined}>
      <section className="sw-hero">
        <div className="sw-cloud">
          <Cloud />
        </div>
        <Sea className="sw-sea sw-sea-back" layers={SEA_BACK} />
        <div className="sw-ship">
          <Galleon star={STAR[core]} />
        </div>
        <Sea className="sw-sea sw-sea-front" layers={SEA_FRONT} />
        <div className="sw-shade" aria-hidden />

        <header className="sw-top">
          <div className="sw-brand">
            <AnchorMark />
            AgentOS
          </div>
          <ul className="sw-nav">
            {NAV.map(([id, label]) => (
              <li key={id}>
                <button type="button" onClick={() => jump(id)}>
                  {label}
                </button>
              </li>
            ))}
          </ul>
        </header>

        <div className="sw-copy">
          <div className="sw-kicker">Agent command deck</div>
          <h1 className="sw-h1 sw-serif">
            Set a course. The <em>crew</em> takes the helm.
          </h1>
          <p className="sw-lede">
            Name where you want to go. AgentOS picks the role, the agents plot the route, and nothing leaves port without your hand on it.
          </p>
          <form
            className="sw-goal"
            onSubmit={(e) => {
              e.preventDefault();
              void startGoal();
            }}
          >
            <label htmlFor="deck-goal" className="sr-only">
              Give the crew a goal
            </label>
            <input
              id="deck-goal"
              value={goal}
              onChange={(e) => {
                setGoal(e.target.value);
                if (routing?.state === "error") setRouting(null);
              }}
              placeholder="e.g. “Plan a 3-day trip to Jaipur under 15000”"
              className="sw-input"
              autoComplete="off"
            />
            <button type="submit" className="sw-btn sw-btn-ink sw-btn-lg" disabled={!goal.trim() || routing?.state === "routing"}>
              {routing?.state === "routing" ? "Charging…" : "Hoist sail →"}
            </button>
          </form>
          {routing && (
            <p role="status" className="sw-status" data-error={routing.state === "error" || undefined}>
              {routing.state === "error" ? `No role can take this goal yet: ${routing.text}` : routing.text}
            </p>
          )}
          <div className="sw-tallies">
            <button type="button" onClick={() => go("missions")} className="sw-tag">
              <small>Under way</small>
              <b>{summary.running}</b>
            </button>
            <button type="button" onClick={() => go("approvals")} className="sw-tag" data-hot={summary.waiting > 0 || undefined}>
              <small>Waiting for you</small>
              <b>{summary.waiting}</b>
            </button>
          </div>
          <div className="sw-engine">
            <i style={{ background: STAR[core] }} />
            <strong className="font-semibold">Mission engine {core}</strong>
            <span>· {coreReason}</span>
          </div>
        </div>
      </section>

      <div className="sw-body">
        <section id="sw-stage">
          <div className="sw-head">
            <div>
              <div className="sw-kicker">Below deck</div>
              <h2 className="sw-h2 sw-serif">
                The crew, <em>at work</em>
              </h2>
            </div>
            <div className="sw-controls !mt-0">
              <ModeBadges modes={summary.modes} />
              <button type="button" className={`sw-btn ${demo.playing ? "" : "sw-btn-ink"}`} onClick={toggleDemo}>
                {demo.playing ? `Stop demo (${demo.progress}%)` : "▶ Play demo mission"}
              </button>
              <button type="button" className="sw-btn" aria-pressed={sound.on} onClick={sound.toggle} title="Subtle sound cues for tool calls, finished steps and approvals (off by default)">
                {sound.on ? "Sound on" : "Sound off"}
              </button>
              <button type="button" className="sw-btn" aria-pressed={mode === "2d"} disabled={!hasWebgl} onClick={() => setMode(mode === "3d" ? "2d" : "3d")} title={hasWebgl ? "Switch between the 3D and 2D deck (remembered)" : "WebGL is not available"}>
                {mode === "3d" ? "Switch to 2D" : "Switch to 3D"}
              </button>
            </div>
          </div>

          <div className="sw-stage theme-dark">
            {show3d ? (
              <SceneBoundary fallback={fallback}>
                <Suspense fallback={<Deck2D core={core} note="Loading 3D deck…" />}>
                  <DeckScene
                    core={core}
                    still={reduced}
                    visible={visible}
                    tier={tier}
                    onTier={setTier}
                    onStats={debug ? setStats : undefined}
                    onLost={() => setLost(true)}
                    crew={{
                      agents,
                      graph: focus && !demo.playing ? { tasks: focus.tasks, revealed } : null,
                      focusAgent: hero?.agentId ?? selected,
                      roles: deck.roles.map((r) => ({ id: r.id, name: r.name })),
                      live,
                      modes,
                      hovered: hover?.id ?? null,
                      onHover: (id, at) => setHover(id && at ? { id, ...at } : null),
                      onSelect: (id) => {
                        setHover((h) => (h?.id === id ? null : h));
                        setSelected((s) => (s === id ? null : id));
                      },
                    }}
                  />
                </Suspense>
              </SceneBoundary>
            ) : (
              fallback
            )}

            <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="sw-pin pointer-events-auto max-w-[min(34rem,100%)]">
                <small>Mission engine</small>
                <div className="mt-0.5 flex items-center gap-2 text-sm font-semibold">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-[#241c12]" style={{ background: STAR[core] }} />
                  {core}
                  <span className="truncate font-normal opacity-70">· {coreReason}</span>
                </div>
              </div>
              <div className="pointer-events-auto flex gap-2">
                <button type="button" onClick={() => go("missions")} className="sw-pin text-left">
                  <small>Running</small>
                  <div className="sw-serif text-xl">{summary.running}</div>
                </button>
                <button type="button" onClick={() => go("approvals")} className={`sw-pin text-left ${summary.waiting ? "sw-pin-hot" : ""}`}>
                  <small>Waiting for you</small>
                  <div className="sw-serif text-xl">{summary.waiting}</div>
                </button>
              </div>
            </div>

            {demo.playing && (
              <div className="sw-demo-ribbon pointer-events-none absolute left-1/2 top-20 -translate-x-1/2">
                DEMO · REPLAY OF RECORDED OFFLINE RUNS · NOT LIVE
              </div>
            )}

            {hover && hovered && (
              <div className="pointer-events-none fixed z-50 w-64 rounded-xl border border-white/10 bg-panel/95 p-3 text-xs shadow-2xl" style={{ left: Math.min(hover.x + 14, window.innerWidth - 270), top: hover.y + 14 }}>
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: accentOf(hovered.role) }} />
                  <span className="font-semibold text-white">{hovered.name}</span>
                </div>
                <div className="mt-1 font-mono text-[10px] text-slate-400">
                  {hovered.id} · {roleName(hovered.role)}
                </div>
                <dl className="mt-2 space-y-1 text-slate-300">
                  <div><dt className="inline text-slate-500">Capability </dt><dd className="inline font-mono">{hovered.capability ?? "—"}</dd></div>
                  <div><dt className="inline text-slate-500">Tools </dt><dd className="inline font-mono">{hovered.tools.length ? hovered.tools.join(", ") : "none"}</dd></div>
                  <div><dt className="inline text-slate-500">Permissions </dt><dd className="inline font-mono">{hovered.permissions.length ? hovered.permissions.join(", ") : "none"}</dd></div>
                  <div><dt className="inline text-slate-500">Now </dt><dd className="inline">{STATUS_LABEL[effectiveStatus(hoveredLive?.status, hoveredLive?.since ?? 0, now)]}{hoveredLive?.step ? ` · ${hoveredLive.step}` : ""}</dd></div>
                </dl>
              </div>
            )}

            {/* Approval moment: dim the deck, the camera dollies to the agent, the card appears. */}
            <AnimatePresence>
              {hero && (
                <>
                  <div className="pointer-events-none absolute inset-0 z-20 bg-[radial-gradient(ellipse_at_center,transparent_10%,rgb(5_6_10/0.78)_70%)]" />
                  <ApprovalCard
                    key={hero.kind === "result" ? hero.approval.id : hero.action.id}
                    item={hero}
                    onClose={() => setHero(null)}
                    onDecided={async (mission) => {
                      const events = await feed.after(mission);
                      deck.refresh();
                      void pending.reload();
                      return events;
                    }}
                  />
                </>
              )}
            </AnimatePresence>

            {!demo.playing && focus && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-end justify-between gap-3 p-4">
                <div className="sw-pin pointer-events-auto w-full max-w-md">
                  <label htmlFor="deck-focus">
                    <small>Mission on the deck</small>
                  </label>
                  <select id="deck-focus" className="truncate" value={focus.id} onChange={(e) => setChosen(e.target.value)}>
                    {[...deck.missions].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 25).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.role_id} · {m.status.toLowerCase().replaceAll("_", " ")} · {m.goal.slice(0, 60)}
                      </option>
                    ))}
                  </select>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className="sw-btn" onClick={() => void feed.replay(focus)} title="Replay this mission's last run from its event log">
                      ↻ Replay last run
                    </button>
                    <button type="button" className="sw-btn" onClick={() => go("missions", focus.id)}>
                      Open mission
                    </button>
                  </div>
                </div>
                {heroItems.length > 0 && !hero && (
                  <button type="button" onClick={() => setHero(heroItems[0])} className="sw-pin sw-pin-hot pointer-events-auto text-left">
                    <small>Waiting for you</small>
                    <div className="text-sm font-bold">Review here ({heroItems.length}) →</div>
                  </button>
                )}
              </div>
            )}

            {debug && stats && (
              <div className="absolute right-3 top-24 z-10 rounded-lg bg-black/70 px-3 py-2 font-mono text-[11px] leading-5 text-emerald-300">
                {stats.fps} fps · {stats.calls} calls · {(stats.triangles / 1000).toFixed(1)}k tris
                <br />
                quality {stats.tier} · dpr {stats.dpr}
                {reduced ? " · reduced motion" : ""}
              </div>
            )}
            {reduced && show3d && <div className="absolute left-4 top-24 font-mono text-[10px] uppercase tracking-widest text-slate-500">Reduced motion: still view</div>}
          </div>
        </section>

        {selected && byId.get(selected) && (
          <AgentDrawer agent={byId.get(selected)!} roleName={roleName(byId.get(selected)!.role)} mission={demo.playing ? null : (focus ?? null)} demo={demo.playing} onClose={() => setSelected(null)} />
        )}

        <div className="sr-only" role="status" aria-live="polite">
          {live.announcement ?? `Mission Engine ${summary.core}. ${summary.reason}`}
        </div>

        <section id="sw-chart" className="sw-chart grid gap-6">
          <div className="sw-head !mb-0">
            <div>
              <div className="sw-kicker">Charts and logs</div>
              <h2 className="sw-h2 sw-serif">
                Where we are, <em>and what happened</em>
              </h2>
            </div>
            <p>The route of the mission on deck, who is aboard, and every call the crew has made.</p>
          </div>

          {demo.playing ? (
            <Card title="Role showcase" kicker="Demo replay">
              <DemoShowcase live={live} />
            </Card>
          ) : (
            focus &&
            isShowcaseRole(focus.role_id) && (
              <Card title={SHOWCASE_TITLE[focus.role_id]} kicker="Showcase">
                <LiveShowcase mission={focus} actions={pending.data?.all ?? []} />
              </Card>
            )
          )}

          {focus && !demo.playing && (
            <Card title={focus.goal.slice(0, 70)} kicker="Timeline">
              {progress ? (
                <Timeline progress={progress} now={clock} role={focus.role_id} />
              ) : progressApi.error ? (
                <p className="text-sm text-rose-300">Could not load progress: {progressApi.error}</p>
              ) : (
                <p className="text-sm text-slate-500">Loading the timeline…</p>
              )}
            </Card>
          )}

          <div className="sw-grid">
            <div className="sw-col">
              <Card title="Agents" kicker={demo.playing ? "Demo replay" : "Hands on deck"}>
                {active.length === 0 ? (
                  <p className="text-sm text-slate-400">
                    No agent is working right now. Run a mission, or press <strong className="text-slate-200">Play demo mission</strong> to replay recorded offline runs.
                  </p>
                ) : (
                  <ul className="divide-y divide-white/10" aria-label="Agents and what they are doing">
                    {active.map(({ agent, state, status }) => {
                      const task = demo.playing ? undefined : progress?.tasks.find((t) => t.agent_id === agent.id);
                      const ring = task ? stepText(task) : null;
                      return (
                        <li key={agent.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                          {ring ? <RingTimer fraction={ring.fraction} color={ring.color} label={`${agent.id}: ${ring.text}`} /> : <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center"><span className="h-2 w-2 rounded-full" style={{ background: STATUS_DOT[status] }} /></span>}
                          <button type="button" onClick={() => setSelected(agent.id)} className="w-28 shrink-0 truncate text-left font-mono text-xs hover:underline sm:w-36" style={{ color: accentOf(agent.role) }}>{agent.id}</button>
                          <span className="w-28 shrink-0 text-xs text-slate-400">{STATUS_LABEL[status]}{state?.station ? ` · ${STATIONS.find((s) => s.id === state.station)?.label}` : ""}</span>
                          <span className="min-w-[10rem] flex-1 truncate text-slate-200">{state?.step}</span>
                          {ring && <span className="hidden shrink-0 font-mono text-[10px] text-slate-500 sm:inline">{ring.text}</span>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
              <Card title="Standing missions" kicker="On a schedule">
                <StandingPanel now={clock} />
              </Card>
            </div>
            <div className="sw-col">
              <Card id="sw-log" title="Live activity" kicker="Ship's log">
                <ActivityFeed items={activity} roleOf={(id) => byId.get(id)?.role ?? ""} onAgent={setSelected} />
              </Card>
              <Card id="sw-crew" title="Crew" kicker={`${deck.roles.length} roles`}>
                <ul className="space-y-1">
                  {deck.roles.map((role) => (
                    <li key={role.id}>
                      <button type="button" onClick={() => go("roles", role.id)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-white/5">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: accentOf(role.id), boxShadow: `0 0 0 2px #18213a, 0 0 0 3px ${accentOf(role.id)}` }} />
                        <span className="min-w-0 flex-1 truncate text-slate-200">{role.name}</span>
                        <span className="font-mono text-xs text-slate-400">{role.agents.length}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title="Tool stations" kicker="Rigging">
                <ul className="space-y-1.5 text-sm">
                  {STATIONS.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-2">
                      <span className="text-slate-200">{s.label}</span>
                      <span className="font-mono text-xs text-slate-400">{modes[s.id]}</span>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title="About the demo" kicker="Recorded">
                <p className="text-xs text-slate-400">
                  Replays six real offline runs recorded {DEMO_RECORDED_AT.slice(0, 10)} (fixtures, no keys), paced for viewing:
                </p>
                <ul className="mt-2 space-y-0.5 text-xs text-slate-400">
                  {DEMO_GOALS.map((g) => (
                    <li key={g.role}><span style={{ color: accentOf(g.role) }}>{roleName(g.role)}</span> · {g.goal}</li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-slate-500">Add <code className="font-mono">?debug=1</code> for frame rate and draw calls.</p>
              </Card>
            </div>
          </div>
        </section>
      </div>

      <footer className="sw-foot">
        <p>Fair winds. Every outward step still waits for you.</p>
        <Sea className="sw-sea" layers={SEA_FOOT} />
      </footer>
    </div>
  );
}
