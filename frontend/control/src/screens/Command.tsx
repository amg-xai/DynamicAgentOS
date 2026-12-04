import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import CountUp from "@/components/rb/CountUp";
import SpotlightCard from "@/components/rb/SpotlightCard";
import { api, type RouteDecision } from "@/api";
import { useDeck } from "@/lib/deck";
import { useFeedback } from "@/lib/feedback";
import { useDebounced } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { CALENDAR_ROLE_ID, openGoal } from "@/lib/openGoal";
import { lookOf } from "@/roles";
import { Button, StatusPill, timeAgo } from "@/ui";
import BalloonDrop, { LANDED_EVENT } from "@/components/BalloonDrop";
import NightSky from "@/components/NightSky";
import RoleCard from "@/components/RoleCard";
import "@/components/balloon.css";

function Scene() {
  const deck = useDeck();
  const { lite } = usePerf();
  const reduce = useReducedMotion() ?? false;
  const still = lite || reduce;
  const counts = new Map<string, number>();
  deck.missions.forEach((m) =>
    counts.set(m.role_id, (counts.get(m.role_id) ?? 0) + 1),
  );
  return (
    <section
      className={`bd-hero ${still ? "bd-still" : ""}`}
      aria-label="Command deck"
    >
      <div className="bd-sky">
        <NightSky still={still} className="bd-canvas" />
        <div className="bd-copy">
          <div className="bd-kicker">Command deck</div>
          <h1 className="bd-tagline">
            Your agents,
            <br />
            one orchestrator.
          </h1>
          <p className="bd-lede">
            Describe a goal. AgentOS routes it to a role, plans a mission, and
            stops for your approval before anything leaves this machine.
          </p>
          <button type="button" className="bd-live" onClick={() => go("live")}>
            <i aria-hidden /> Watch agents work live →
          </button>
        </div>
        <BalloonDrop still={still} />
        <div className="bd-wordmark" aria-hidden>
          {[..."AgentOS"].map((ch, i) => (
            <span key={i} style={{ animationDelay: `${0.15 + i * 0.06}s` }}>
              {ch}
            </span>
          ))}
        </div>
      </div>
      <RoleCard roles={deck.roles} counts={counts} still={still} />
    </section>
  );
}

function PromptBar() {
  const deck = useDeck();
  const [goal, setGoal] = useState("");
  const debounced = useDebounced(goal.trim(), 400);
  const [decision, setDecision] = useState<RouteDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The orchestrator module dropped from the hero lands here.
  const [landed, setLanded] = useState(0);
  useEffect(() => {
    const onLand = () => setLanded(Date.now());
    window.addEventListener(LANDED_EVENT, onLand);
    return () => window.removeEventListener(LANDED_EVENT, onLand);
  }, []);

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
      notify({
        kind: "info",
        title: "Type a goal first",
        body: "For example: “Plan a 3-day trip to Jaipur under 15000”.",
      });
      document.getElementById("prompt-bar")?.focus();
      return;
    }
    try {
      const routed =
        decision && debounced === text ? decision : await api.route(text);
      const next = await openGoal(routed, text);
      notify({
        kind: "info",
        title: `Routed to ${routed.role_name}`,
        body: routed.intent
          ? `Understood as: ${routed.intent.toLowerCase()}. ${next}`
          : next,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      notify({
        kind: "info",
        title: "Pick who should take this",
        body: "The goal was not recognised. Choose an agent below the prompt bar.",
      });
    }
  };
  const pickCalendar = async () => {
    const text = goal.trim();
    try {
      const next = await openGoal(
        {
          role_id: CALENDAR_ROLE_ID,
          role_name: "Your calendar",
          score: 0,
          matched: [],
          intent: "A calendar event",
        },
        text,
      );
      notify({ kind: "info", title: "Added for approval", body: next });
    } catch (e) {
      notify({
        kind: "error",
        title: "Could not read an event",
        body: e instanceof Error ? e.message : String(e),
      });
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
        {landed ? (
          <motion.span
            key={landed}
            aria-hidden
            className="grid h-7 w-7 place-items-center rounded-lg bg-[#f6efe0] font-mono text-xs font-bold text-[#191b3d] shadow-[0_6px_14px_-6px_#000]"
            initial={{ y: -70, rotate: 24, opacity: 0 }}
            animate={{ y: 0, rotate: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 320, damping: 14 }}
          >
            ›_
          </motion.span>
        ) : (
          <span className="font-mono text-cyan">›</span>
        )}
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
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex flex-wrap items-center gap-2 text-slate-300"
          >
            {decision.intent ? `${decision.intent} →` : "Routes to"}
            <span
              className="rounded-full px-2.5 py-0.5 font-semibold text-void"
              style={{ background: lookOf(decision.role_id).color }}
            >
              {decision.role_name}
            </span>
          </motion.div>
        )}
        {error && goal.trim() && (
          // Never a dead end: when the goal is not recognised, pick who should take it.
          <div className="space-y-2">
            <div className="text-amber">
              Not sure which agent this is for. Pick one and your goal goes with
              it:
            </div>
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
              <button
                key={e}
                type="button"
                onClick={() => setGoal(e)}
                className="rounded-full bg-white/5 px-3 py-1 text-xs text-slate-400 hover:bg-white/10 hover:text-white"
              >
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  color,
  onClick,
}: {
  label: string;
  value: number;
  color: string;
  onClick: () => void;
}) {
  const { lite } = usePerf();
  const body = (
    <button
      type="button"
      onClick={onClick}
      className="block w-full p-5 text-left"
    >
      <div className="text-4xl font-bold" style={{ color }}>
        <CountUp to={value} duration={1.2} />
      </div>
      <div className="mt-1 text-xs uppercase tracking-widest text-slate-400">
        {label}
      </div>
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
  const waiting =
    deck.missions.filter((m) => m.status === "WAITING_APPROVAL").length +
    deck.pendingActions;
  const unread = deck.notifications.filter((n) => !n.read).length;
  return (
    <div className="space-y-10">
      <Scene />
      <PromptBar />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat
          label="Missions"
          value={deck.missions.length}
          color="#3df5ff"
          onClick={() => go("missions")}
        />
        <Stat
          label="Waiting for you"
          value={waiting}
          color="#ffb020"
          onClick={() => go("approvals")}
        />
        <Stat
          label="Standing missions"
          value={deck.standingCount}
          color="#8b5cf6"
          onClick={() => go("autopilot")}
        />
        <Stat
          label="Unread"
          value={unread}
          color="#34d399"
          onClick={() => go("memory")}
        />
      </div>
      {deck.missions.length > 0 && (
        <div className="glass rounded-2xl p-5">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-[0.18em] text-slate-300">
            Latest missions
          </h3>
          <ul className="divide-y divide-white/5">
            {deck.missions.slice(0, 6).map((m, i) => (
              <motion.li
                key={m.id}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: i * 0.05 }}
              >
                <button
                  type="button"
                  onClick={() => go("missions", m.id)}
                  className="flex w-full items-center gap-3 py-2.5 text-left hover:text-white"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: lookOf(m.role_id).color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-slate-200">
                    {m.goal}
                  </span>
                  <StatusPill status={m.status} />
                  <span className="w-16 text-right font-mono text-[11px] text-slate-500">
                    {timeAgo(m.updated_at)}
                  </span>
                </button>
              </motion.li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
