import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { AnimatePresence, motion } from "motion/react";
import Aurora from "@/components/rb/Aurora";
import ClickSpark from "@/components/rb/ClickSpark";
import Dock, { type DockItemData } from "@/components/rb/Dock";
import Galaxy from "@/components/rb/Galaxy";
import type { Notification } from "@/api";
import { AssistantProvider } from "@/assistant/store";
import { DeckProvider, healthTone, useDeck } from "@/lib/deck";
import { usePerf } from "@/lib/perf";
import { go, useRoute } from "@/lib/router";
import { Button } from "@/ui";
import Command from "@/screens/Command";

const Deck = lazy(() => import("@/screens/Deck"));
const Live = lazy(() => import("@/screens/Live"));
const Roles = lazy(() => import("@/screens/Roles"));
const Missions = lazy(() => import("@/screens/Missions"));
const Approvals = lazy(() => import("@/screens/Approvals"));
const Autopilot = lazy(() => import("@/screens/Autopilot"));
const Integrations = lazy(() => import("@/screens/Integrations"));
const Accounts = lazy(() => import("@/screens/Accounts"));
const Memory = lazy(() => import("@/screens/Memory"));
const Help = lazy(() => import("@/screens/Help"));
const AssistantPanel = lazy(() => import("@/assistant/Panel"));
const CartBotPanel = lazy(() => import("@/components/CartBotPanel"));

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

const NAV = [
  { id: "command", label: "Command", key: "c", d: "M12 2v4M12 18v4M2 12h4M18 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" },
  { id: "deck", label: "Deck", key: "d", d: "M12 3 4 7.5v9L12 21l8-4.5v-9L12 3ZM12 12l8-4.5M12 12v9M12 12 4 7.5M8 5.2l8 4.6" },
  { id: "live", label: "Live", key: "l", d: "M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v.01M2 12a10 10 0 0 1 20 0" },
  { id: "roles", label: "Roles", key: "r", d: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM2 12h20M12 2c3 3 3 17 0 20M12 2c-3 3-3 17 0 20" },
  { id: "missions", label: "Missions", key: "m", d: "M5 6h4v4H5zM15 14h4v4h-4zM15 4h4v4h-4zM9 8h6M17 8v6M7 10v6h8" },
  { id: "approvals", label: "Approvals", key: "a", d: "M12 2 4 6v6c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V6l-8-4ZM8.5 12l2.5 2.5L16 9.5" },
  { id: "autopilot", label: "Autopilot", key: "p", d: "M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1M12 8l3 4-3 4-3-4 3-4Z" },
  { id: "integrations", label: "Integrations", key: "i", d: "M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0V7ZM12 16v5" },
  { id: "accounts", label: "Accounts", key: "u", d: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0ZM4 21a8 8 0 0 1 16 0M19 4l1.5 1.5L23 3" },
  { id: "memory", label: "Memory", key: "y", d: "M4 6c0-2 3.6-3 8-3s8 1 8 3-3.6 3-8 3-8-1-8-3ZM4 6v6c0 2 3.6 3 8 3s8-1 8-3V6M4 12v6c0 2 3.6 3 8 3s8-1 8-3v-6" },
  { id: "help", label: "Help & FAQ", key: "h", d: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" },
];

function ThemeToggle() {
  const { mode, theme, cycle } = useTheme();
  const label = mode === "system" ? `Theme: system (${theme})` : `Theme: ${mode}`;
  return (
    <button type="button" onClick={cycle} className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-slate-300 hover:bg-white/5" title={`${label}. Click to change.`} aria-label={label}>
      {theme === "light" ? <Sun size={14} /> : <Moon size={14} />}
      <span className="hidden sm:inline">{mode === "system" ? "Auto" : mode === "light" ? "Light" : "Dark"}</span>
    </button>
  );
}

function Background({ screen }: { screen: string }) {
  const { lite } = usePerf();
  const { theme } = useTheme();
  if (theme === "light") {
    // Stars belong to the dark sky: light mode uses a soft aurora (or the static gradient).
    if (lite || screen === "deck" || screen === "command") return <div className="backdrop-static fixed inset-0 -z-10" />;
    return (
      <div className="backdrop-static fixed inset-0 -z-10">
        <Aurora colorStops={["#c4b5fd", "#67e8f9", "#fde68a"]} amplitude={0.7} blend={0.55} speed={0.4} opacity={0.35} dpr={1} />
      </div>
    );
  }
  // The deck has its own WebGL scene; a second full-screen one behind it would halve its frame rate.
  if (lite || screen === "deck") return <div className="backdrop-static fixed inset-0 -z-10" />;
  return (
    <div className="backdrop-static fixed inset-0 -z-10">
      {screen === "command" ? (
        <Galaxy
          transparent
          density={1.2}
          glowIntensity={0.35}
          hueShift={200}
          saturation={0.6}
          twinkleIntensity={0.4}
          rotationSpeed={0.04}
          mouseRepulsion
          repulsionStrength={1.5}
          starSpeed={0.4}
          dpr={1.25}
        />
      ) : (
        <Aurora colorStops={["#1d1640", "#3df5ff", "#8b5cf6"]} amplitude={0.8} blend={0.6} speed={0.5} opacity={0.35} dpr={1} />
      )}
    </div>
  );
}

function Toasts() {
  const { notifications, status } = useDeck();
  const seen = useRef<Set<string> | null>(null);
  const [toasts, setToasts] = useState<Notification[]>([]);
  useEffect(() => {
    if (status === undefined) return; // not loaded yet
    if (seen.current === null) {
      // First load: remember what already exists; only new ones toast.
      seen.current = new Set(notifications.map((n) => n.id));
      return;
    }
    const fresh = notifications.filter((n) => !seen.current!.has(n.id) && !n.read);
    fresh.forEach((n) => seen.current!.add(n.id));
    if (fresh.length) setToasts((t) => [...fresh, ...t].slice(0, 4));
  }, [notifications]);
  useEffect(() => {
    if (!toasts.length) return;
    const id = window.setTimeout(() => setToasts((t) => t.slice(0, -1)), 9000);
    return () => window.clearTimeout(id);
  }, [toasts]);
  return (
    <div className="fixed right-4 top-20 z-50 flex w-80 flex-col gap-3" aria-live="polite">
      <AnimatePresence>
        {toasts.map((n) => (
          <motion.div
            key={n.id}
            initial={{ opacity: 0, x: 60, scale: 0.95 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 60 }}
            className="glass rounded-xl p-4"
            style={{ borderColor: n.level === "action_required" ? "#ffb02088" : undefined }}
          >
            <div className="text-sm font-semibold text-white">{n.title}</div>
            {n.body && <div className="mt-1 line-clamp-3 text-xs text-slate-400">{n.body}</div>}
            <div className="mt-3 flex gap-2">
              {n.level === "action_required" && (
                <Button variant="amber" className="px-3 py-1 text-xs" onClick={() => go("approvals")}>
                  Review
                </Button>
              )}
              <Button className="px-3 py-1 text-xs" onClick={() => setToasts((t) => t.filter((x) => x.id !== n.id))}>
                Dismiss
              </Button>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function TopBar() {
  const { lite, reason, setLite } = usePerf();
  const deck = useDeck();
  const tone = healthTone(deck.health);
  const unread = deck.notifications.filter((n) => !n.read).length;
  const role = deck.status?.user_role ?? "…";
  return (
    <>
    {lite && reason && (
      <div className="relative z-40 flex items-center justify-center gap-3 bg-amber/15 px-4 py-1.5 text-xs text-amber">
        Performance mode turned on: {reason}.
        <button type="button" className="underline" onClick={() => setLite(false)}>
          Turn effects back on
        </button>
      </div>
    )}
    {deck.outdated && (
      <div role="alert" className="relative z-40 bg-bad/20 px-4 py-2 text-center text-sm text-rose-100">
        This AgentOS server is running older code than Mission Control ({window.location.host}), so missions, approvals
        and autopilot can't load. Restart the server (stop it, then run <code className="font-mono">python -m agentos serve</code> again).
      </div>
    )}
    <header className="sticky top-0 z-40 flex items-center justify-between gap-4 border-b border-white/5 bg-panel/60 px-6 py-3 backdrop-blur-xl">
      <button type="button" className="flex items-center gap-3 text-left" onClick={() => go("command")}>
        <span className="relative flex h-3 w-3">
          <span className="animate-pulse-ring absolute inline-flex h-full w-full rounded-full" style={{ background: tone.color }} />
          <span className="relative inline-flex h-3 w-3 rounded-full" style={{ background: tone.color }} />
        </span>
        <span className="font-bold tracking-tight text-white">
          AgentOS <span className="text-slate-500">/</span> <span className="text-cyan">Mission Control</span>
        </span>
        <span className="hidden font-mono text-[11px] text-slate-500 md:inline">{tone.label}</span>
      </button>
      <div className="flex items-center gap-3">
        {deck.error && (
          <span className="max-w-xs truncate font-mono text-xs text-bad" title={deck.error}>
            {deck.status ? "Some data failed to load" : "API unreachable"}
          </span>
        )}
        <ThemeToggle />
        <button type="button" onClick={() => go("memory")} className="relative rounded-lg px-2 py-1 text-xs text-slate-300 hover:bg-white/5" title="Notifications">
          Inbox
          {unread > 0 && <span className="ml-1.5 rounded-full bg-amber px-1.5 font-mono text-[10px] font-bold text-void">{unread}</span>}
        </button>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300" title={reason ?? "Swap WebGL for static gradients"}>
          <input type="checkbox" className="accent-cyan" checked={lite} onChange={(e) => setLite(e.target.checked)} />
          Performance mode
        </label>
        <OperatorBadge role={role} />
      </div>
    </header>
    </>
  );
}

/** Corner badge for the active user role (viewer is read-only). */
function OperatorBadge({ role }: { role: string }) {
  const color = role === "admin" ? "#f43f5e" : role === "operator" ? "#3df5ff" : "#94a3b8";
  return (
    <motion.div
      className="relative flex items-center gap-2 rounded-lg px-3 py-1.5"
      style={{ background: `linear-gradient(135deg, ${color}26, transparent)`, boxShadow: `inset 0 0 0 1px ${color}55` }}
      whileHover={{ rotateX: 12, rotateY: -12, scale: 1.05 }}
      transition={{ type: "spring", stiffness: 300, damping: 15 }}
      title={role === "viewer" ? "Viewer: read-only" : `Signed in as ${role}`}
    >
      <span className="h-2 w-2 rounded-full" style={{ background: color, boxShadow: `0 0 10px ${color}` }} />
      <span className="font-mono text-[11px] uppercase tracking-widest" style={{ color }}>
        {role}
      </span>
    </motion.div>
  );
}

function useShortcuts() {
  useEffect(() => {
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target?.closest?.("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        if (!window.location.hash.startsWith("#/command") && window.location.hash !== "" && window.location.hash !== "#/") go("command");
        window.setTimeout(() => document.getElementById("prompt-bar")?.focus(), 50);
        return;
      }
      if (e.key === "g") {
        pendingG = Date.now();
        return;
      }
      if (Date.now() - pendingG < 1200) {
        const item = NAV.find((n) => n.key === e.key);
        if (item) go(item.id);
        pendingG = 0;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function Shell() {
  const route = useRoute();
  const deck = useDeck();
  const { lite } = usePerf();
  const { theme } = useTheme();
  useShortcuts();
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [route.screen, route.param]);
  const waiting = deck.missions.filter((m) => m.status === "WAITING_APPROVAL").length + deck.pendingActions;

  const items: DockItemData[] = NAV.map((n) => ({
    icon: <Icon d={n.d} />,
    label: `${n.label}  (g ${n.key})`,
    active: route.screen === n.id,
    badge: n.id === "approvals" && waiting > 0 ? waiting : undefined,
    onClick: () => go(n.id),
  }));

  const screen = (() => {
    switch (route.screen) {
      case "deck":
        return <Deck />;
      case "live":
        return <Live />;
      case "roles":
        return <Roles roleId={route.param} goal={route.query.get("goal") ?? ""} />;
      case "missions":
        return <Missions missionId={route.param} />;
      case "approvals":
        return <Approvals />;
      case "autopilot":
        return <Autopilot />;
      case "integrations":
        return <Integrations />;
      case "accounts":
        return <Accounts />;
      case "memory":
        return <Memory />;
      case "help":
        return <Help questionId={route.param} />;
      default:
        return <Command />;
    }
  })();

  const content = (
    <div className="grain min-h-full">
      <Background screen={route.screen} />
      <TopBar />
      <main className="mx-auto max-w-7xl px-6 pb-40 pt-10">
        <Suspense fallback={<div className="py-24 text-center font-mono text-sm text-slate-500">Loading module…</div>}>
          {/* CSS entry animation: the new screen mounts at once and never waits on an exit. */}
          <div key={route.screen + (route.param ?? "")} className={lite ? undefined : "screen-enter"}>
            {screen}
          </div>
        </Suspense>
      </main>
      <nav aria-label="Main" className="pointer-events-none fixed inset-x-0 bottom-0 z-40 h-32 [&>*]:pointer-events-auto">
        <Dock items={items} accentColor={theme === "light" ? "#0891b2" : "#3df5ff"} badgeColor="#ffb020" magnification={lite ? 50 : 72} baseItemSize={48} theme={theme} />
      </nav>
      <Toasts />
      <Suspense fallback={null}>
        <AssistantPanel />
        <CartBotPanel />
      </Suspense>
    </div>
  );

  return lite ? (
    content
  ) : (
    <ClickSpark sparkColor={["#3df5ff", "#8b5cf6", "#ffb020"]} sparkCount={10} sparkRadius={22} duration={450}>
      {content}
    </ClickSpark>
  );
}

export default function App() {
  return (
    <DeckProvider>
      <AssistantProvider>
        <Shell />
      </AssistantProvider>
    </DeckProvider>
  );
}
