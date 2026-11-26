// Agent Command Deck (phase 1: scene foundation). The 3D stage is decorative; every
// fact it shows is also in the HUD below it as text, real buttons and a live region.
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useDeck } from "@/lib/deck";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import Deck2D from "@/deck/Deck2D";
import { accentOf } from "@/deck/palette";
import { debugEnabled, initialTier, useDeckMode, usePageVisible, useReducedMotion, type Tier } from "@/deck/quality";
import type { DebugStats } from "@/deck/scene";
import { useDeckSummary } from "@/deck/state";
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
  const debug = debugEnabled();
  const [announcement, setAnnouncement] = useState("");

  // Announce engine state changes for screen readers (the 3D scene is aria-hidden).
  useEffect(() => {
    setAnnouncement(`Mission Engine ${summary.core}: ${summary.reason}`);
  }, [summary.core, summary.reason]);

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
  const fallback = <Deck2D core={summary.core} note={why ?? "3D view failed: showing the 2D deck"} />;

  return (
    <div>
      <ScreenTitle kicker="Agent command deck" title="Deck">
        <div className="flex flex-wrap items-center gap-2">
          <ModeBadges modes={summary.modes} />
          <Button
            className="px-3 py-1.5 text-xs"
            aria-pressed={mode === "2d"}
            disabled={!hasWebgl}
            onClick={() => setMode(mode === "3d" ? "2d" : "3d")}
            title={hasWebgl ? "Switch between the 3D and 2D deck (remembered)" : "WebGL is not available"}
          >
            {mode === "3d" ? "Switch to 2D" : "Switch to 3D"}
          </Button>
        </div>
      </ScreenTitle>

      <div className="glass relative h-[62vh] min-h-[460px] overflow-hidden rounded-3xl">
        {show3d ? (
          <SceneBoundary fallback={fallback}>
            <Suspense fallback={<Deck2D core={summary.core} note="Loading 3D deck…" />}>
              <DeckScene
                core={summary.core}
                still={reduced}
                visible={visible}
                tier={tier}
                onTier={setTier}
                onStats={debug ? setStats : undefined}
                onLost={() => setLost(true)}
              />
            </Suspense>
          </SceneBoundary>
        ) : (
          fallback
        )}

        {/* Overlay HUD: real text over the stage. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="glass pointer-events-auto rounded-xl px-4 py-2.5">
            <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-slate-400">Mission engine</div>
            <div className="mt-0.5 flex items-center gap-2 text-sm font-semibold text-white">
              <span className="h-2 w-2 rounded-full" style={{ background: { idle: "#3df5ff", thinking: "#8b5cf6", error: "#f43f5e", done: "#ffffff" }[summary.core] }} />
              {summary.core}
              <span className="font-normal text-slate-400">· {summary.reason}</span>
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
        {announcement}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Panel title="Crew">
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {deck.roles.map((role) => {
              const color = accentOf(role.id);
              const active = deck.missions.filter((m) => m.role_id === role.id && m.status === "RUNNING").length;
              return (
                <li key={role.id}>
                  <button type="button" onClick={() => go("roles", role.id)} className="flex w-full items-center gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5 text-left ring-1 ring-white/5 hover:ring-white/20" style={{ boxShadow: `inset 3px 0 0 ${color}` }}>
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 10px ${color}` }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-white">{role.name}</span>
                      <Mono>
                        {role.agents.length} agents{active ? ` · ${active} running` : ""}
                      </Mono>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>
        <Panel title="About this view">
          <p className="text-sm text-slate-400">
            Phase 1 of the command deck: the platform and the Mission Engine core. The core reflects real mission
            state (idle, thinking, error, done). Agents, tool stations and the live task graph arrive in the next
            phases.
          </p>
          <p className="mt-3 text-xs text-slate-500">
            Add <code className="font-mono">?debug=1</code> to the address for frame rate and draw calls.
          </p>
        </Panel>
      </div>
    </div>
  );
}
