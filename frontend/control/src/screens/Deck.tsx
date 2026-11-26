// Agent Command Deck. The 3D stage is decorative; every fact it shows is also in the HUD
// as text, real buttons and a polite live region. Phase 2: agent creatures, states, tool
// stations and beams, driven by a replay of recorded real offline runs (labelled DEMO).
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { api, type AgentInfo } from "@/api";
import { useDeck } from "@/lib/deck";
import { useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { effectiveStatus } from "@/deck/agents3d";
import Deck2D from "@/deck/Deck2D";
import { DEMO_GOALS, DEMO_RECORDED_AT, useDemoPlayer } from "@/deck/demo";
import { accentOf, type CoreState } from "@/deck/palette";
import { debugEnabled, initialTier, useDeckMode, usePageVisible, useReducedMotion, type Tier } from "@/deck/quality";
import { EMPTY, reduce, type AgentStatus, type DeckEvent, type DeckLive } from "@/deck/reducer";
import type { DebugStats } from "@/deck/scene";
import { useDeckSummary } from "@/deck/state";
import { STATIONS, stationMode } from "@/deck/stations";
import { Button, Mono, Panel, ScreenTitle } from "@/ui";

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
    { key: "offline", label: "OFFLINE", color: "#64748b", n: modes.offline },
    { key: "free", label: "FREE", color: "#3df5ff", n: modes.free },
    { key: "live", label: "LIVE", color: "#f43f5e", n: modes.live },
  ].filter((m) => m.n > 0);
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Provider modes">
      {items.map((m) => (
        <span key={m.key} className="rounded-md px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest" style={{ color: m.color, background: `${m.color}1f`, boxShadow: `inset 0 0 0 1px ${m.color}55` }} title={`${m.n} provider${m.n === 1 ? "" : "s"} in ${m.label.toLowerCase()} mode`}>
          {m.label} {m.n}
        </span>
      ))}
    </div>
  );
}

type Action = { type: "event"; event: DeckEvent; name: (id: string) => string } | { type: "reset" };

function liveReducer(state: DeckLive, action: Action): DeckLive {
  return action.type === "reset" ? EMPTY : reduce(state, action.event, Date.now(), action.name);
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
  const demo = useDemoPlayer(
    useCallback((event: DeckEvent) => dispatch({ type: "event", event, name: agentName }), [agentName]),
    useCallback(() => dispatch({ type: "reset" }), []),
  );
  // Re-render twice a second while a replay runs so decays (done -> idle) show in the HUD.
  useEffect(() => {
    if (!demo.playing) return;
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [demo.playing]);

  const replayCore = demo.playing ? coreFromLive(live) : null;
  const core: CoreState = replayCore ?? summary.core;
  const coreReason = replayCore ? `DEMO replay: agents ${replayCore === "thinking" ? "working" : replayCore}` : summary.reason;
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

  return (
    <div>
      <ScreenTitle kicker="Agent command deck" title="Deck">
        <div className="flex flex-wrap items-center gap-2">
          <ModeBadges modes={summary.modes} />
          <Button variant={demo.playing ? "ghost" : "primary"} className="px-3 py-1.5 text-xs" onClick={() => (demo.playing ? demo.stop() : demo.play())}>
            {demo.playing ? `Stop demo (${demo.progress}%)` : "▶ Play demo mission"}
          </Button>
          <Button className="px-3 py-1.5 text-xs" aria-pressed={mode === "2d"} disabled={!hasWebgl} onClick={() => setMode(mode === "3d" ? "2d" : "3d")} title={hasWebgl ? "Switch between the 3D and 2D deck (remembered)" : "WebGL is not available"}>
            {mode === "3d" ? "Switch to 2D" : "Switch to 3D"}
          </Button>
        </div>
      </ScreenTitle>

      <div className="glass relative h-[66vh] min-h-[480px] overflow-hidden rounded-3xl">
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
                  roles: deck.roles.map((r) => ({ id: r.id, name: r.name })),
                  live,
                  modes,
                  hovered: hover?.id ?? null,
                  onHover: (id, at) => setHover(id && at ? { id, ...at } : null),
                  onSelect: (id) => setHover((h) => (h?.id === id ? null : h)),
                }}
              />
            </Suspense>
          </SceneBoundary>
        ) : (
          fallback
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="glass pointer-events-auto rounded-xl px-4 py-2.5">
            <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-slate-400">Mission engine</div>
            <div className="mt-0.5 flex items-center gap-2 text-sm font-semibold text-white">
              <span className="h-2 w-2 rounded-full" style={{ background: { idle: "#3df5ff", thinking: "#8b5cf6", error: "#f43f5e", done: "#ffffff" }[core] }} />
              {core}
              <span className="font-normal text-slate-400">· {coreReason}</span>
            </div>
          </div>
          <div className="pointer-events-auto flex gap-2">
            <button type="button" onClick={() => go("missions")} className="glass rounded-xl px-4 py-2 text-left">
              <div className="font-mono text-[10px] uppercase tracking-[0.25em] text-slate-400">Running</div>
              <div className="text-xl font-bold text-violet">{summary.running}</div>
            </button>
            <button type="button" onClick={() => go("approvals")} className="glass rounded-xl px-4 py-2 text-left" style={summary.waiting ? { boxShadow: "inset 0 0 0 1px #ffb02088, 0 0 24px -8px #ffb020" } : undefined}>
              <div className="font-mono text-[10px] uppercase tracking-[0.25em] text-slate-400">Waiting for you</div>
              <div className="text-xl font-bold text-amber">{summary.waiting}</div>
            </button>
          </div>
        </div>

        {demo.playing && (
          <div className="pointer-events-none absolute left-1/2 top-20 -translate-x-1/2 rounded-full bg-amber/90 px-4 py-1 font-mono text-[11px] font-bold tracking-widest text-void">
            DEMO · REPLAY OF RECORDED OFFLINE RUNS · NOT LIVE
          </div>
        )}

        {hover && hovered && (
          <div className="pointer-events-none fixed z-50 w-64 rounded-xl border border-white/10 bg-[#0d1020]/95 p-3 text-xs shadow-2xl" style={{ left: Math.min(hover.x + 14, window.innerWidth - 270), top: hover.y + 14 }}>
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

        {debug && stats && (
          <div className="absolute bottom-3 right-3 rounded-lg bg-black/70 px-3 py-2 font-mono text-[11px] leading-5 text-emerald-300">
            {stats.fps} fps · {stats.calls} calls · {(stats.triangles / 1000).toFixed(1)}k tris
            <br />
            quality {stats.tier} · dpr {stats.dpr}
            {reduced ? " · reduced motion" : ""}
          </div>
        )}
        {reduced && show3d && <div className="absolute bottom-3 left-3 font-mono text-[10px] uppercase tracking-widest text-slate-500">Reduced motion: still view</div>}
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {live.announcement ?? `Mission Engine ${summary.core}. ${summary.reason}`}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_22rem]">
        <Panel title={`Agents${demo.playing ? " · demo replay" : ""}`}>
          {active.length === 0 ? (
            <p className="text-sm text-slate-500">
              No agent is working right now. Run a mission, or press <strong className="text-slate-300">Play demo mission</strong> to replay recorded offline runs.
            </p>
          ) : (
            <ul className="divide-y divide-white/5" aria-label="Agents and what they are doing">
              {active.map(({ agent, state, status }) => (
                <li key={agent.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_DOT[status] }} />
                  <span className="w-36 shrink-0 truncate font-mono text-xs" style={{ color: accentOf(agent.role) }}>{agent.id}</span>
                  <span className="w-28 shrink-0 text-xs text-slate-400">{STATUS_LABEL[status]}{state?.station ? ` · ${STATIONS.find((s) => s.id === state.station)?.label}` : ""}</span>
                  <span className="min-w-0 truncate text-slate-200">{state?.step}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <div className="space-y-6">
          <Panel title="Crew">
            <ul className="space-y-1.5">
              {deck.roles.map((role) => (
                <li key={role.id}>
                  <button type="button" onClick={() => go("roles", role.id)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-white/5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: accentOf(role.id), boxShadow: `0 0 8px ${accentOf(role.id)}` }} />
                    <span className="min-w-0 flex-1 truncate text-slate-200">{role.name}</span>
                    <Mono>{role.agents.length}</Mono>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Tool stations">
            <ul className="space-y-1 text-sm">
              {STATIONS.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2">
                  <span className="text-slate-300">{s.label}</span>
                  <Mono>{modes[s.id]}</Mono>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="About the demo">
            <p className="text-xs text-slate-400">
              Replays six real offline runs recorded {DEMO_RECORDED_AT.slice(0, 10)} (fixtures, no keys), paced for viewing:
            </p>
            <ul className="mt-2 space-y-0.5 text-xs text-slate-500">
              {DEMO_GOALS.map((g) => (
                <li key={g.role}><span style={{ color: accentOf(g.role) }}>{roleName(g.role)}</span> · {g.goal}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-slate-500">Add <code className="font-mono">?debug=1</code> for frame rate and draw calls.</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
