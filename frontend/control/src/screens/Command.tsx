import { lazy, Suspense, useEffect, useState } from "react";
import { motion } from "motion/react";
import CountUp from "@/components/rb/CountUp";
import Orb from "@/components/rb/Orb";
import SpotlightCard from "@/components/rb/SpotlightCard";
import { api, type RouteDecision } from "@/api";
import { healthTone, useDeck } from "@/lib/deck";
import { useFeedback } from "@/lib/feedback";
import { useDebounced } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { CALENDAR_ROLE_ID, openGoal } from "@/lib/openGoal";
import { lookOf } from "@/roles";
import { Button, StatusPill, timeAgo } from "@/ui";
import KineticText from "@/components/KineticText";

const HeroHelix = lazy(() => import("@/components/HeroHelix"));

function Hero() {
  const deck = useDeck();
  const { lite } = usePerf();
  const roles = deck.roles.map((r) => ({ id: r.id, name: r.name.split(" (")[0] }));
  if (lite || roles.length === 0) return <Core />;
  return (
    <Suspense fallback={<Core />}>
      <HeroHelix roles={roles} />
    </Suspense>
  );
}

const ORB_COLORS: Record<string, string[]> = {
  "#3df5ff": ["#3df5ff", "#8b5cf6", "#0b1a4a"],
  "#ffb020": ["#ffb020", "#8b5cf6", "#3a1d05"],
  "#f43f5e": ["#f43f5e", "#ffb020", "#3a0512"],
};

function Core() {
  const deck = useDeck();
  const { lite } = usePerf();
  const tone = healthTone(deck.health);
  const counts = new Map<string, number>();
  deck.missions.forEach((m) => counts.set(m.role_id, (counts.get(m.role_id) ?? 0) + 1));
  const max = Math.max(1, ...counts.values());
  const roles = deck.roles;

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[560px]">
      <div className="absolute inset-[18%]">
        {lite ? (
          <div
            className="h-full w-full rounded-full"
            style={{ background: `radial-gradient(circle at 40% 35%, ${tone.color}, #1d1640 55%, transparent 70%)` }}
          />
        ) : (
          <Orb colors={ORB_COLORS[tone.color]} glow={1.2} hoverIntensity={0.6} followCursor clickPulse dpr={1.25} />
        )}
      </div>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <div className="font-mono text-[11px] uppercase tracking-[0.35em]" style={{ color: tone.color }}>
          {tone.label}
        </div>
        <div className="mt-2 text-5xl font-bold text-white">
          <CountUp to={deck.missions.length} duration={1.4} />
        </div>
        <div className="text-xs uppercase tracking-widest text-slate-400">missions</div>
      </div>
      {/* Role satellites on a slowly turning ring; each stays upright via a counter-rotation. */}
      <div className="animate-orbit absolute inset-0" style={{ ["--orbit-duration" as string]: "90s" }}>
        <div className="absolute inset-[4%] rounded-full border border-white/5" />
        {roles.map((role, i) => {
          const angle = (i / roles.length) * Math.PI * 2 - Math.PI / 2;
          const look = lookOf(role.id);
          const size = 44 + 26 * ((counts.get(role.id) ?? 0) / max);
          return (
            <div
              key={role.id}
              className="absolute"
              style={{ left: `${50 + 46 * Math.cos(angle)}%`, top: `${50 + 46 * Math.sin(angle)}%`, transform: "translate(-50%, -50%)" }}
            >
              <div className="animate-counter" style={{ ["--orbit-duration" as string]: "90s" }}>
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.25 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => go("roles", role.id)}
                  className="group relative flex items-center justify-center rounded-full font-bold text-white"
                  style={{
                    width: size,
                    height: size,
                    background: `radial-gradient(circle at 35% 30%, ${look.color}, ${look.color}33 70%)`,
                    boxShadow: `0 0 28px -4px ${look.color}, inset 0 0 12px #ffffff33`,
                  }}
                  aria-label={`${role.name}: ${counts.get(role.id) ?? 0} missions`}
                >
                  <span className="text-lg drop-shadow">{look.glyph}</span>
                  <span className="pointer-events-none absolute top-full mt-2 whitespace-nowrap rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-medium opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
                    {role.name} · {counts.get(role.id) ?? 0}
                  </span>
                </motion.button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PromptBar() {
  const deck = useDeck();
  const [goal, setGoal] = useState("");
  const debounced = useDebounced(goal.trim(), 400);
  const [decision, setDecision] = useState<RouteDecision | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    if (!debounced) {
      setDecision(null);
      setError(null);
      return;
    }
    api.route(debounced).then(
      (d) => live && (setDecision(d), setError(null)),
      (e: Error) => live && (setDecision(null), setError(e.message)),
    );
    return () => {
      live = false;
    };
  }, [debounced]);

  const notify = useFeedback();
  const launch = async () => {
    const text = goal.trim();
    if (!text) {
      notify({ kind: "info", title: "Type a goal first", body: "For example: “Plan a 3-day trip to Jaipur under 15000”." });
      document.getElementById("prompt-bar")?.focus();
      return;
    }
    try {
      const routed = decision && debounced === text ? decision : await api.route(text);
      const next = await openGoal(routed, text);
      notify({ kind: "info", title: `Routed to ${routed.role_name}`, body: routed.intent ? `Understood as: ${routed.intent.toLowerCase()}. ${next}` : next });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      notify({ kind: "info", title: "Pick who should take this", body: "The goal was not recognised. Choose an agent below the prompt bar." });
    }
  };
  const pickCalendar = async () => {
    const text = goal.trim();
    try {
      const next = await openGoal({ role_id: CALENDAR_ROLE_ID, role_name: "Your calendar", score: 0, matched: [], intent: "A calendar event" }, text);
      notify({ kind: "info", title: "Added for approval", body: next });
    } catch (e) {
      notify({ kind: "error", title: "Could not read an event", body: e instanceof Error ? e.message : String(e) });
    }
  };
  const example = deck.roles.flatMap((r) => r.examples.slice(0, 1)).slice(0, 4);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void launch();
        }}
        className="glass flex items-center gap-3 rounded-2xl p-2 pl-5 focus-within:shadow-[0_0_60px_-15px_#3df5ff]"
      >
        <span className="font-mono text-cyan">›</span>
        <input
          id="prompt-bar"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="What should your agents do?   (press / to focus)"
          className="min-w-0 flex-1 bg-transparent py-3 text-lg text-white placeholder:text-slate-500 focus:outline-none"
          autoComplete="off"
          maxLength={8000}
        />
        <Button variant="primary" type="submit" className="px-6 py-3">
          Launch
        </Button>
      </form>
      <div className="mt-3 min-h-12 px-2 text-sm" aria-live="polite">
        {decision && (
          <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="flex flex-wrap items-center gap-2 text-slate-300">
            {decision.intent ? `${decision.intent} →` : "Routes to"}
            <span className="rounded-full px-2.5 py-0.5 font-semibold text-void" style={{ background: lookOf(decision.role_id).color }}>
              {decision.role_name}
            </span>
          </motion.div>
        )}
        {error && goal.trim() && (
          // Never a dead end: when the goal is not recognised, pick who should take it.
          <div className="space-y-2">
            <div className="text-amber">Not sure which agent this is for. Pick one and your goal goes with it:</div>
            <div className="flex flex-wrap gap-2">
              {deck.roles.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => go("roles", r.id, { goal: goal.trim() })}
                  className="rounded-full px-3 py-1 text-xs font-semibold text-void hover:brightness-110"
                  style={{ background: lookOf(r.id).color }}
                >
                  {r.name}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void pickCalendar()}
                className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white hover:bg-white/20"
              >
                A calendar event
              </button>
            </div>
          </div>
        )}
        {!goal && example.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {example.map((e) => (
              <button key={e} type="button" onClick={() => setGoal(e)} className="rounded-full bg-white/5 px-3 py-1 text-xs text-slate-400 hover:bg-white/10 hover:text-white">
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, color, onClick }: { label: string; value: number; color: string; onClick: () => void }) {
  const { lite } = usePerf();
  const body = (
    <button type="button" onClick={onClick} className="block w-full p-5 text-left">
      <div className="text-4xl font-bold" style={{ color }}>
        <CountUp to={value} duration={1.2} />
      </div>
      <div className="mt-1 text-xs uppercase tracking-widest text-slate-400">{label}</div>
    </button>
  );
  return lite ? (
    <div className="glass rounded-2xl">{body}</div>
  ) : (
    <SpotlightCard className="glass rounded-2xl" spotlightColor={`${color}40`}>
      {body}
    </SpotlightCard>
  );
}

export default function Command() {
  const deck = useDeck();
  const waiting = deck.missions.filter((m) => m.status === "WAITING_APPROVAL").length + deck.pendingActions;
  const unread = deck.notifications.filter((n) => !n.read).length;
  return (
    <div className="space-y-10">
      <div className="grid items-center gap-8 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <div data-ghost="AGENTS">
            <div className="type-kicker mb-4 font-mono text-xs uppercase text-cyan/80">Command deck</div>
            <h1 className="type-hero text-[clamp(2.8rem,5.2vw,5.6rem)]">
              <KineticText text="Your agents," />
              <br />
              <span className="type-glow">
                <KineticText text="one orchestrator." delay={0.3} />
              </span>
            </h1>
          </div>
          <p className="mt-5 max-w-md text-slate-400">
            Describe a goal. AgentOS routes it to a role, plans a mission, and stops for your approval before anything
            leaves this machine.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button variant="primary" className="px-5 py-2.5" onClick={() => go("live")}>
              Watch agents work live →
            </Button>
            <Button className="px-5 py-2.5" onClick={() => go("roles")}>
              Meet the crew
            </Button>
          </div>
        </div>
        <Hero />
      </div>
      <PromptBar />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Missions" value={deck.missions.length} color="#3df5ff" onClick={() => go("missions")} />
        <Stat label="Waiting for you" value={waiting} color="#ffb020" onClick={() => go("approvals")} />
        <Stat label="Standing missions" value={deck.standingCount} color="#8b5cf6" onClick={() => go("autopilot")} />
        <Stat label="Unread" value={unread} color="#34d399" onClick={() => go("memory")} />
      </div>
      {deck.missions.length > 0 && (
        <div className="glass rounded-2xl p-5">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-[0.18em] text-slate-300">Latest missions</h3>
          <ul className="divide-y divide-white/5">
            {deck.missions.slice(0, 6).map((m, i) => (
              <motion.li key={m.id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05 }}>
                <button type="button" onClick={() => go("missions", m.id)} className="flex w-full items-center gap-3 py-2.5 text-left hover:text-white">
                  <span className="h-2 w-2 rounded-full" style={{ background: lookOf(m.role_id).color }} />
                  <span className="min-w-0 flex-1 truncate text-sm text-slate-200">{m.goal}</span>
                  <StatusPill status={m.status} />
                  <span className="w-16 text-right font-mono text-[11px] text-slate-500">{timeAgo(m.updated_at)}</span>
                </button>
              </motion.li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
