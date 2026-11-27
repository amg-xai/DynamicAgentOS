// n8n-style workflow canvas driven only by the mission's event log.
// Tasks are node cards wired by their dependencies; each shows its agent's icon. Activity
// events (domain/activity.py) drive the motion: tool chips name what was searched, and a
// hand-off sends the agent's avatar down to a site node ("Searching Blinkit for tomato…").
// Nothing is animated that the log does not record. Live runs stream in; finished runs replay.
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { MissionEvent, Site, Task, TaskStatus } from "@/api";
import ActivityIcon, { agentIcon } from "@/components/ActivityIcon";
import { cn } from "@/lib/utils";
import { lookOf } from "@/roles";
import { STATUS_COLOR, timeAgo } from "@/ui";

const NODE_W = 200;
const NODE_H = 78;
const COL_GAP = 90;
const ROW_GAP = 52;
const PAD = 40;
const SITE_GAP = 110; // room for up to four tool chips under a node
const SITE_ROW = 22;
const SITE_HEAD = 48;
const SITE_MAX_ROWS = 6;

interface Pos {
  x: number;
  y: number;
}

/** One activity line, exactly as the log recorded it. */
export interface Act {
  seq: number;
  task: string;
  time: string;
  action: string;
  agent_id: string;
  verb: string;
  icon: string;
  site?: string;
  subject?: string;
  count?: number;
  url?: string;
  mode?: string;
}

export function activities(events: MissionEvent[]): Act[] {
  const out: Act[] = [];
  for (const e of events) {
    const a = e.details?.activity as Omit<Act, "seq" | "task" | "time" | "action"> | undefined;
    if (!a || !e.task_id) continue;
    if (e.action !== "agent_activity" && e.action !== "tool_completed" && e.action !== "tool_started") continue;
    out.push({ ...a, seq: e.sequence, task: e.task_id, time: e.timestamp, action: e.action });
  }
  return out;
}

// ---------------------------------------------------------------- layout

interface SiteNode {
  key: string;
  task: string;
  site: string;
  items: Act[];
  pos: Pos;
  height: number;
}

function layout(tasks: Task[], acts: Act[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map<string, number>();
  const visit = (id: string, trail: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (trail.has(id)) return 0;
    trail.add(id);
    const deps = (byId.get(id)?.dependencies ?? []).filter((d) => byId.has(d));
    const d = deps.length ? Math.max(...deps.map((x) => visit(x, trail))) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  tasks.forEach((t) => visit(t.id, new Set()));
  const columns: string[][] = [];
  tasks.forEach((t) => (columns[depth.get(t.id)!] ??= []).push(t.id));
  const tallest = Math.max(1, ...columns.map((c) => c.length));
  const mainHeight = PAD * 2 + tallest * NODE_H + (tallest - 1) * ROW_GAP;
  const positions = new Map<string, Pos>();
  columns.forEach((ids, col) => {
    const colHeight = ids.length * NODE_H + (ids.length - 1) * ROW_GAP;
    const top = (mainHeight - colHeight) / 2;
    ids.forEach((id, row) => positions.set(id, { x: PAD + col * (NODE_W + COL_GAP), y: top + row * (NODE_H + ROW_GAP) }));
  });
  // Site nodes: one per (task, site) that received a hand-off, under that task's column.
  const grouped = new Map<string, SiteNode>();
  for (const act of acts) {
    if (act.verb !== "handoff" || !act.site || !positions.has(act.task)) continue;
    const key = `${act.task}@${act.site}`;
    const node = grouped.get(key) ?? { key, task: act.task, site: act.site, items: [], pos: { x: 0, y: 0 }, height: 0 };
    node.items.push(act);
    grouped.set(key, node);
  }
  const stackBottom = new Map<number, number>();
  for (const node of grouped.values()) {
    const at = positions.get(node.task)!;
    const column = Math.round((at.x - PAD) / (NODE_W + COL_GAP));
    const top = stackBottom.get(column) ?? mainHeight - PAD + SITE_GAP;
    node.height = SITE_HEAD + Math.min(node.items.length, SITE_MAX_ROWS) * SITE_ROW + (node.items.length > SITE_MAX_ROWS ? SITE_ROW : 0);
    node.pos = { x: at.x, y: top };
    stackBottom.set(column, top + node.height + 24);
  }
  const height = Math.max(mainHeight, ...[...stackBottom.values()].map((b) => b + PAD - 24));
  const width = PAD * 2 + columns.length * NODE_W + (columns.length - 1) * COL_GAP;
  return { positions, sites: [...grouped.values()], width, height };
}

const edgePath = (a: Pos, b: Pos) => {
  const x1 = a.x + NODE_W;
  const y1 = a.y + NODE_H / 2;
  const x2 = b.x;
  const y2 = b.y + NODE_H / 2;
  const dx = Math.max(50, (x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
};

const sitePath = (task: Pos, site: Pos) => {
  const x = task.x + NODE_W / 2;
  const y1 = task.y + NODE_H;
  const y2 = site.y;
  const dy = (y2 - y1) / 2;
  return `M ${x} ${y1} C ${x} ${y1 + dy}, ${x} ${y2 - dy}, ${x} ${y2}`;
};

// ---------------------------------------------------------------- playback

interface Frame {
  seq: number;
  status: Record<string, TaskStatus>;
  tools: Record<string, { id: string; label: string; done: boolean }[]>;
  pulse: string | null;
  act: Act | null;
  log: string;
}

const VERB: Record<string, string> = {
  think: "Thinking about", read: "Reading", search: "Searching", compare: "Comparing", select: "Choosing",
  draft: "Drafting", handoff: "Handing off", wait_approval: "Waiting for you on", schedule: "Scheduling",
};

/** Frames for everything logged at or after `from`, starting from the statuses before it. */
function framesFrom(events: MissionEvent[], tasks: Task[], from: number, siteName: (id: string) => string): Frame[] {
  const status: Record<string, TaskStatus> = {};
  for (const e of events) {
    if (e.sequence >= from || !e.task_id) continue;
    if (e.action === "task_created") status[e.task_id] = (e.details.status as TaskStatus) ?? "PENDING";
    if (e.action === "task_state_changed") status[e.task_id] = e.details.to as TaskStatus;
  }
  tasks.forEach((t) => (status[t.id] ??= "PENDING"));
  const deps = new Map(tasks.map((t) => [t.id, t.dependencies]));
  let current: Frame = { seq: from - 1, status, tools: {}, pulse: null, act: null, log: "Execution started" };
  const frames: Frame[] = [current];
  for (const e of events) {
    if (e.sequence < from || !e.task_id) continue;
    const id = e.task_id;
    const act = (e.details?.activity ?? null) as Act | null;
    const withAct = act ? { ...act, seq: e.sequence, task: id, time: e.timestamp, action: e.action } : null;
    if (e.action === "task_state_changed") {
      const to = e.details.to as TaskStatus;
      const sourceEdge = to === "READY" ? ((deps.get(id) ?? []).map((d) => `${d}->${id}`)[0] ?? null) : null;
      current = {
        ...current,
        seq: e.sequence,
        status: { ...current.status, [id]: to },
        pulse: sourceEdge,
        act: null,
        log: `${id}: ${String(e.details.from ?? "").toLowerCase()} → ${to.toLowerCase().replaceAll("_", " ")}`,
      };
    } else if (e.action === "tool_started" || e.action === "tool_completed") {
      const tool = String(e.details.tool_id ?? "tool");
      const label = withAct?.subject ? `${tool} · ${withAct.subject}` : tool;
      const list = [...(current.tools[id] ?? [])];
      const open = list.findIndex((t) => t.id === tool && !t.done);
      if (e.action === "tool_started") list.push({ id: tool, label, done: false });
      else if (open >= 0) list[open] = { id: tool, label: withAct?.count !== undefined ? `${label} (${withAct.count})` : label, done: true };
      current = {
        ...current,
        seq: e.sequence,
        tools: { ...current.tools, [id]: list.slice(-4) },
        pulse: null,
        act: withAct,
        log: `${id}: ${tool} ${e.action === "tool_started" ? `${(VERB[withAct?.verb ?? ""] ?? "calling").toLowerCase()} ${withAct?.subject ?? ""}…` : "returned"}`,
      };
    } else if (e.action === "agent_activity" && withAct) {
      const where = withAct.site ? ` on ${siteName(withAct.site)}` : "";
      current = {
        ...current,
        seq: e.sequence,
        pulse: null,
        act: withAct,
        log: `${withAct.agent_id}: ${VERB[withAct.verb] ?? withAct.verb} ${withAct.subject ?? ""}${where}`,
      };
    } else if (e.action === "approval_requested") {
      current = { ...current, seq: e.sequence, pulse: null, act: null, log: `${id}: waiting for your approval` };
    } else {
      continue;
    }
    frames.push(current);
  }
  return frames;
}

const delayOf = (frame: Frame | undefined) =>
  !frame ? 400 : frame.act?.verb === "handoff" ? 1000 : frame.pulse ? 520 : frame.act ? 480 : 380;

// ---------------------------------------------------------------- nodes

const BADGE: Record<string, string> = { COMPLETED: "✓", FAILED: "✕", WAITING_APPROVAL: "✋", BLOCKED: "⛔", CANCELLED: "–" };

function Node({ task, pos, status, icon, tools, selected, onSelect, outputs, role }: {
  task: Task;
  pos: Pos;
  status: TaskStatus;
  icon: string;
  tools: { id: string; label: string; done: boolean }[];
  selected: boolean;
  onSelect: () => void;
  outputs: number;
  role: string;
}) {
  const color = STATUS_COLOR[status] ?? "#94a3b8";
  const running = status === "RUNNING";
  const tint = lookOf(role).color;
  return (
    <motion.button
      type="button"
      onClick={onSelect}
      initial={{ opacity: 0, scale: 0.8 }}
      animate={{ opacity: 1, scale: 1, x: status === "FAILED" ? [0, -6, 6, -4, 4, 0] : 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 20 }}
      className={cn("theme-dark absolute flex items-stretch overflow-visible rounded-xl text-left", selected && "z-10")}
      style={{
        left: pos.x,
        top: pos.y,
        width: NODE_W,
        height: NODE_H,
        background: "linear-gradient(180deg, #161a26, #0e1019)",
        boxShadow: `0 0 0 ${selected ? 2 : 1}px ${selected ? "#3df5ff" : `${color}66`}, 0 10px 30px -12px #000, 0 0 ${running ? 34 : status === "WAITING_APPROVAL" ? 26 : 0}px -6px ${color}`,
      }}
      aria-label={`${task.title}: ${status}`}
    >
      <span className="absolute -left-[6px] top-1/2 h-3 w-3 -translate-y-1/2 rounded-full border-2 bg-panel" style={{ borderColor: color }} />
      <span className="absolute -right-[6px] top-1/2 h-3 w-3 -translate-y-1/2 rounded-full" style={{ background: color }} />
      {/* agent avatar: its icon, a spinning ring while it works, a status badge when done */}
      <span className="relative flex w-14 shrink-0 items-center justify-center rounded-l-xl" style={{ background: `${tint}1f` }}>
        <span className="relative flex h-9 w-9 items-center justify-center rounded-full" style={{ background: `${tint}33`, color: tint }}>
          <ActivityIcon name={icon} size={18} />
          {running && <span className="absolute -inset-1 animate-spin rounded-full border-2 border-t-transparent" style={{ borderColor: `${color} transparent ${color} ${color}` }} />}
          {status === "WAITING_APPROVAL" && <span className="animate-pulse-ring absolute -inset-1 rounded-full ring-2 ring-amber" />}
        </span>
        {BADGE[status] && (
          <motion.span key={status} initial={{ scale: 0 }} animate={{ scale: 1 }} className="absolute bottom-2 right-1.5 flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold text-void" style={{ background: color }}>
            {BADGE[status]}
          </motion.span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center px-3">
        <span className="truncate text-sm font-semibold text-white">{task.title}</span>
        <span className="truncate font-mono text-[10px] text-slate-500">{task.agent_id}</span>
        <span className="mt-1 font-mono text-[10px] uppercase tracking-wider" style={{ color }}>
          {status.replaceAll("_", " ").toLowerCase()}
          {task.review_required ? " · review" : ""}
        </span>
      </span>
      {outputs > 0 && status === "COMPLETED" && (
        <span className="absolute -top-2 right-2 rounded-full bg-ok px-1.5 font-mono text-[10px] font-bold text-void">{outputs} out</span>
      )}
      <span className="absolute left-0 right-0 top-full mt-1.5 flex flex-col gap-1">
        <AnimatePresence>
          {tools.map((t, i) => (
            <motion.span
              key={`${t.id}${i}`}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className="truncate rounded-md px-1.5 py-0.5 font-mono text-[9px]"
              style={{ background: t.done ? "#34d39922" : "#8b5cf633", color: t.done ? "#6ee7b7" : "#ddd6fe" }}
            >
              {t.done ? "✓" : "⟳"} {t.label}
            </motion.span>
          ))}
        </AnimatePresence>
      </span>
    </motion.button>
  );
}

function SiteBox({ node, site, shown, linksOpen, flash }: { node: SiteNode; site: Site | undefined; shown: Act[]; linksOpen: boolean; flash: boolean }) {
  const name = site?.name ?? node.site;
  const offline = shown.some((a) => a.mode === "offline");
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0, scale: flash ? 1.04 : 1 }}
      className="theme-dark absolute rounded-xl border border-dashed px-3 py-2"
      style={{
        left: node.pos.x,
        top: node.pos.y,
        width: NODE_W,
        minHeight: node.height,
        borderColor: flash ? "#ffb020" : "#ffb02066",
        background: "linear-gradient(180deg, #1d160a, #0e1019)",
        boxShadow: flash ? "0 0 32px -6px #ffb020" : "none",
      }}
    >
      <div className="flex items-center gap-2 text-amber">
        <ActivityIcon name={site?.icon ?? "store"} size={16} />
        <span className="truncate text-sm font-semibold">{name}</span>
        <span className="ml-auto font-mono text-[9px] uppercase text-slate-500">{site?.search_url ? "search" : "open only"}</span>
      </div>
      <div className="mb-1 font-mono text-[9px] text-slate-500">{offline ? "offline sample data" : "hand-off links"} · you open them</div>
      <ul className="space-y-0.5">
        {shown.slice(0, SITE_MAX_ROWS).map((a) => (
          <motion.li key={a.seq} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} className="flex items-center gap-1.5 text-[11px] text-slate-300">
            {/* ✓ priced match · ○ no match found · ↗ link only (no search was priced) */}
            <span className={a.count === undefined ? "text-cyan" : a.count ? "text-ok" : "text-slate-500"} title={a.count === undefined ? "Link only" : a.count ? "Match found" : "No match found"}>
              {a.count === undefined ? "↗" : a.count ? "✓" : "○"}
            </span>
            {linksOpen && a.url ? (
              <a href={a.url} target="_blank" rel="noopener noreferrer" className="truncate underline decoration-dotted hover:text-amber" onClick={(e) => e.stopPropagation()}>
                {a.subject}
              </a>
            ) : (
              <span className="truncate">{a.subject}</span>
            )}
          </motion.li>
        ))}
        {shown.length > SITE_MAX_ROWS && <li className="text-[10px] text-slate-500">+{shown.length - SITE_MAX_ROWS} more</li>}
      </ul>
    </motion.div>
  );
}

// ---------------------------------------------------------------- canvas

export interface Playback {
  /** First event sequence to animate; earlier events give the starting statuses. */
  from: number;
  key: number;
}

export default function WorkflowCanvas({
  tasks,
  events,
  selected,
  onSelect,
  play,
  live,
  linksOpen,
  sites,
  role,
  lite,
}: {
  tasks: Task[];
  events: MissionEvent[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  play: Playback | null;
  /** A run is in progress: keep consuming new events instead of ending the playback. */
  live: boolean;
  /** Hand-off links become clickable once you approved the result. */
  linksOpen: boolean;
  sites: Site[];
  role: string;
  lite: boolean;
}) {
  const acts = useMemo(() => activities(events), [events]);
  const { positions, sites: siteNodes, width, height } = useMemo(() => layout(tasks, acts), [tasks, acts]);
  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? id;
  const [playing, setPlaying] = useState<Playback | null>(null);
  const [cursor, setCursor] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pos>({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);

  // Start playback whenever the parent asks (a new run, or Replay).
  useEffect(() => {
    if (play) {
      setPlaying(play);
      setCursor(0);
    }
  }, [play]);

  const frames = useMemo(
    () => (playing ? framesFrom(events, tasks, playing.from, siteName) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playing, events, tasks, sites],
  );
  const frame = playing ? frames[Math.min(cursor, frames.length - 1)] ?? null : null;

  // Advance one frame at a time; while live, wait for more events instead of stopping.
  useEffect(() => {
    if (!playing) return;
    if (cursor < frames.length - 1) {
      const id = window.setTimeout(() => setCursor((c) => c + 1), (lite ? 120 : delayOf(frames[cursor + 1])) / speed);
      return () => window.clearTimeout(id);
    }
    if (live) return;
    const id = window.setTimeout(() => setPlaying(null), 1600 / speed);
    return () => window.clearTimeout(id);
  }, [playing, cursor, frames, live, speed, lite]);

  // Wheel zooms the canvas instead of scrolling the page (React's onWheel is passive).
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userMoved.current = true;
      setZoom((z) => Math.min(1.8, Math.max(0.35, z * (e.deltaY > 0 ? 0.92 : 1.08))));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Fit the graph to the container, and keep fitting on resize until you pan or zoom yourself.
  const userMoved = useRef(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      if (userMoved.current || !el.clientWidth) return;
      const z = Math.max(0.4, Math.min(1, (el.clientWidth - 20) / width, (el.clientHeight - 50) / height));
      setZoom(z);
      setPan({ x: Math.max(10, (el.clientWidth - width * z) / 2), y: Math.max(10, (el.clientHeight - 50 - height * z) / 2) });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [width, height]);

  const statusOf = (t: Task) => frame?.status[t.id] ?? t.status;
  const iconOf = (t: Task) => acts.find((a) => a.task === t.id && a.action === "agent_activity")?.icon ?? agentIcon(t.agent_id);
  const seen = (a: Act) => !frame || a.seq <= frame.seq;
  const travelling = frame?.act?.verb === "handoff" && frame.act.site ? siteNodes.find((n) => n.task === frame.act!.task && n.site === frame.act!.site) : undefined;
  const lastRun = [...events].reverse().find((e) => e.action === "run_claimed")?.sequence;

  return (
    <div className="flex flex-col">
      <div className="relative h-[460px] w-full overflow-hidden" ref={box}>
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: "radial-gradient(circle, rgb(255 255 255 / 0.09) 1px, transparent 1.2px)",
            backgroundSize: `${22 * zoom}px ${22 * zoom}px`,
            backgroundPosition: `${pan.x}px ${pan.y}px`,
          }}
        />
        <div
          ref={surface}
          className="absolute inset-0 cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button, a")) return;
            drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
            dragged.current = false;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            const dx = e.clientX - drag.current.x;
            const dy = e.clientY - drag.current.y;
            if (Math.abs(dx) + Math.abs(dy) > 4) {
              dragged.current = true;
              userMoved.current = true;
            }
            setPan({ x: drag.current.px + dx, y: drag.current.py + dy });
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onClick={(e) => {
            if (!dragged.current && !(e.target as HTMLElement).closest("button, a")) onSelect(null);
          }}
        >
          <div className="absolute left-0 top-0 origin-top-left" style={{ width, height, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
            <svg width={width} height={height} className="absolute inset-0 overflow-visible">
              {tasks.flatMap((t) =>
                t.dependencies
                  .filter((d) => positions.has(d))
                  .map((d) => {
                    const source = tasks.find((x) => x.id === d)!;
                    const key = `${d}->${t.id}`;
                    const sourceDone = statusOf(source) === "COMPLETED";
                    const flowing = sourceDone && ["READY", "RUNNING"].includes(statusOf(t));
                    const pulsing = frame?.pulse === key;
                    const path = edgePath(positions.get(d)!, positions.get(t.id)!);
                    const color = sourceDone ? (flowing ? "#8b5cf6" : "#34d399") : "#475569";
                    return (
                      <g key={key}>
                        <path d={path} fill="none" stroke={color} strokeOpacity={0.25} strokeWidth={6} />
                        <path d={path} fill="none" stroke={color} strokeWidth={2} className={flowing || pulsing ? "flow-dash" : undefined} strokeDasharray={flowing || pulsing ? "8 6" : undefined} />
                        {(flowing || pulsing) && !lite && (
                          <circle r={5} fill="#e9d5ff">
                            {/* freeze: a finished one-shot pulse rests on the target port, not at (0, 0) */}
                            <animateMotion dur={pulsing ? "0.5s" : "1.4s"} repeatCount={pulsing ? "1" : "indefinite"} fill="freeze" path={path} />
                          </circle>
                        )}
                      </g>
                    );
                  }),
              )}
              {siteNodes.map((node) => {
                const path = sitePath(positions.get(node.task)!, node.pos);
                const active = travelling?.key === node.key;
                const anySeen = node.items.some(seen);
                return (
                  <g key={node.key}>
                    <path d={path} fill="none" stroke="#ffb020" strokeOpacity={anySeen ? 0.7 : 0.15} strokeWidth={2} strokeDasharray="6 6" className={active ? "flow-dash" : undefined} />
                    {active && !lite && (
                      <g key={frame!.seq}>
                        <circle r={9} fill="#ffb020" opacity={0.9}>
                          <animateMotion dur={`${0.8 / speed}s`} repeatCount="1" fill="freeze" path={path} />
                        </circle>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>
            {tasks.map((t) => (
              <Node
                key={t.id}
                task={t}
                pos={positions.get(t.id)!}
                status={statusOf(t)}
                icon={iconOf(t)}
                tools={frame ? (frame.tools[t.id] ?? []) : []}
                selected={selected === t.id}
                onSelect={() => onSelect(t.id)}
                outputs={t.outputs ? Object.keys(t.outputs).length : 0}
                role={role}
              />
            ))}
            {siteNodes.map((node) =>
              node.items.some(seen) ? (
                <SiteBox
                  key={node.key}
                  node={node}
                  site={sites.find((s) => s.id === node.site)}
                  shown={node.items.filter(seen)}
                  linksOpen={linksOpen && !frame}
                  flash={travelling?.key === node.key}
                />
              ) : null,
            )}
            <AnimatePresence>
              {travelling && frame?.act && (
                <motion.div
                  key={frame.seq}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="pointer-events-none absolute z-20 whitespace-nowrap rounded-lg bg-amber px-2.5 py-1 text-[11px] font-semibold text-void shadow-lg"
                  style={{ left: travelling.pos.x + NODE_W / 2, top: travelling.pos.y - 30, transform: "translateX(-50%)" }}
                >
                  {siteName(frame.act.site!)}: {frame.act.subject}
                  {frame.act.count !== undefined ? ` · ${frame.act.count ? "match found" : "no match"}` : ""}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
        {/* toolbar + live line, like n8n's bottom bar */}
        <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-2">
          <div className="glass flex items-center gap-1 rounded-lg p-1">
            <button type="button" className="rounded px-2 py-0.5 text-sm text-slate-300 hover:bg-white/10" onClick={() => { userMoved.current = true; setZoom((z) => Math.min(1.8, z * 1.15)); }} aria-label="Zoom in">+</button>
            <button type="button" className="rounded px-2 py-0.5 text-sm text-slate-300 hover:bg-white/10" onClick={() => { userMoved.current = true; setZoom((z) => Math.max(0.35, z / 1.15)); }} aria-label="Zoom out">−</button>
          </div>
          <button
            type="button"
            disabled={lastRun === undefined}
            onClick={() => {
              if (lastRun === undefined) return;
              setPlaying({ from: lastRun, key: Date.now() });
              setCursor(0);
            }}
            className="glass rounded-lg px-3 py-1.5 text-xs font-semibold text-cyan hover:bg-cyan/10 disabled:cursor-not-allowed disabled:text-slate-600"
            title="Replay the last run from the mission's event log"
          >
            ▶ Replay execution
          </button>
          <div className="glass flex items-center gap-0.5 rounded-lg p-1" role="group" aria-label="Playback speed">
            {[0.5, 1, 2].map((s) => (
              <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className={cn("rounded px-2 py-0.5 font-mono text-[11px]", speed === s ? "bg-cyan text-void" : "text-slate-300 hover:bg-white/10")}>
                {s}×
              </button>
            ))}
          </div>
          {playing && (
            <button type="button" onClick={() => (live ? setCursor(frames.length - 1) : setPlaying(null))} className="glass rounded-lg px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10">
              Skip ▸▸
            </button>
          )}
          <AnimatePresence mode="wait">
            {frame && (
              <motion.div key={frame.log} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="glass flex min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-[11px] text-slate-200">
                <span className={cn("h-2 w-2 shrink-0 rounded-full", live ? "animate-pulse bg-bad" : "animate-pulse bg-violet")} />
                {live && <span className="text-bad">LIVE</span>}
                <span className="truncate">{frame.log}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <div className="sr-only" aria-live="polite">
          {frame?.log}
        </div>
      </div>
      <ActivityTicker acts={acts} current={frame?.seq ?? null} siteName={siteName} />
    </div>
  );
}

/** Every activity line, newest first, exactly as logged. */
function ActivityTicker({ acts, current, siteName }: { acts: Act[]; current: number | null; siteName: (id: string) => string }) {
  const lines = acts.filter((a) => a.action !== "tool_started").reverse();
  if (!lines.length) {
    return <div className="border-t border-white/5 px-4 py-3 text-xs text-slate-500">No agent activity recorded yet. Run the mission to see each step.</div>;
  }
  return (
    <div className="border-t border-white/5">
      <div className="px-4 pt-3 text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">Agent activity</div>
      <ul className="max-h-48 space-y-0.5 overflow-auto px-2 py-2">
        {lines.map((a) => {
          const now = current !== null && a.seq === current;
          const hidden = current !== null && a.seq > current;
          return (
            <li key={a.seq} className={cn("flex items-center gap-2 rounded-lg px-2 py-1 text-xs transition", now && "bg-amber/15", hidden && "opacity-25")}>
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/5 text-slate-300">
                <ActivityIcon name={a.icon} size={13} />
              </span>
              <span className="font-mono text-[10px] text-slate-500">{a.agent_id}</span>
              <span className="text-slate-300">{VERB[a.verb] ?? a.verb}</span>
              <span className="min-w-0 truncate text-white">{a.subject}</span>
              {a.site && <span className="shrink-0 rounded bg-amber/15 px-1.5 text-[10px] text-amber">{siteName(a.site)}</span>}
              {a.count !== undefined && <span className="shrink-0 font-mono text-[10px] text-emerald-300">{a.count}</span>}
              {a.mode === "offline" && <span className="shrink-0 text-[10px] text-slate-500">offline sample</span>}
              <span className="ml-auto shrink-0 font-mono text-[10px] text-slate-600">{timeAgo(a.time)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
