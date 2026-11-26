// n8n-style workflow canvas. Tasks are node cards wired left-to-right by their dependencies.
// Execution is replayed from the mission's real event log: nodes spin while running, tools
// appear as chips, and data pulses travel along the connections as each node hands off.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { MissionEvent, Task, TaskStatus } from "@/api";
import { cn } from "@/lib/utils";
import { STATUS_COLOR } from "@/ui";

const NODE_W = 200;
const NODE_H = 78;
const COL_GAP = 90;
const ROW_GAP = 46;
const PAD = 40;

interface Pos {
  x: number;
  y: number;
}

function layout(tasks: Task[]) {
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
  const tallest = Math.max(...columns.map((c) => c.length));
  const height = PAD * 2 + tallest * NODE_H + (tallest - 1) * ROW_GAP;
  const positions = new Map<string, Pos>();
  columns.forEach((ids, col) => {
    const colHeight = ids.length * NODE_H + (ids.length - 1) * ROW_GAP;
    const top = (height - colHeight) / 2;
    ids.forEach((id, row) => positions.set(id, { x: PAD + col * (NODE_W + COL_GAP), y: top + row * (NODE_H + ROW_GAP) }));
  });
  const width = PAD * 2 + columns.length * NODE_W + (columns.length - 1) * COL_GAP;
  return { positions, width, height };
}

const edgePath = (a: Pos, b: Pos) => {
  const x1 = a.x + NODE_W;
  const y1 = a.y + NODE_H / 2;
  const x2 = b.x;
  const y2 = b.y + NODE_H / 2;
  const dx = Math.max(50, (x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
};

// ---------------------------------------------------------------- replay

interface Frame {
  status: Record<string, TaskStatus>;
  tools: Record<string, { id: string; done: boolean }[]>;
  /** Edge that just carried data, "from->to". */
  pulse: string | null;
  log: string;
}

/** Statuses before the run being replayed: task_created plus earlier transitions. */
function framesFrom(events: MissionEvent[], tasks: Task[]): Frame[] {
  const runStarts = events.filter((e) => e.action === "run_claimed").map((e) => e.sequence);
  const from = runStarts.length ? runStarts[runStarts.length - 1] : 0;
  const status: Record<string, TaskStatus> = {};
  for (const e of events) {
    if (e.sequence >= from || !e.task_id) continue;
    if (e.action === "task_created") status[e.task_id] = (e.details.status as TaskStatus) ?? "PENDING";
    if (e.action === "task_state_changed") status[e.task_id] = e.details.to as TaskStatus;
  }
  tasks.forEach((t) => (status[t.id] ??= "PENDING"));
  const deps = new Map(tasks.map((t) => [t.id, t.dependencies]));
  let current: Frame = { status, tools: {}, pulse: null, log: "Execution started" };
  const frames: Frame[] = [current];
  for (const e of events) {
    if (e.sequence < from || !e.task_id) continue;
    const id = e.task_id;
    if (e.action === "task_state_changed") {
      const to = e.details.to as TaskStatus;
      // A task becoming READY means data arrived from its finished dependencies.
      const sourceEdge = to === "READY" ? (deps.get(id) ?? []).map((d) => `${d}->${id}`)[0] ?? null : null;
      current = {
        status: { ...current.status, [id]: to },
        tools: current.tools,
        pulse: sourceEdge,
        log: `${id}: ${String(e.details.from ?? "").toLowerCase()} → ${to.toLowerCase().replaceAll("_", " ")}`,
      };
      frames.push(current);
    } else if (e.action === "tool_started" || e.action === "tool_completed") {
      const tool = String(e.details.tool_id ?? "tool");
      const list = [...(current.tools[id] ?? [])];
      const existing = list.findIndex((t) => t.id === tool && !t.done);
      if (e.action === "tool_started") list.push({ id: tool, done: false });
      else if (existing >= 0) list[existing] = { id: tool, done: true };
      current = { ...current, tools: { ...current.tools, [id]: list }, pulse: null, log: `${id}: ${tool} ${e.action === "tool_started" ? "calling…" : "returned"}` };
      frames.push(current);
    } else if (e.action === "approval_requested") {
      current = { ...current, pulse: null, log: `${id}: waiting for your approval` };
      frames.push(current);
    }
  }
  return frames;
}

// ---------------------------------------------------------------- component

const ICON: Record<string, string> = {
  COMPLETED: "✓",
  FAILED: "✕",
  WAITING_APPROVAL: "✋",
  BLOCKED: "⛔",
  CANCELLED: "–",
};

function Node({ task, pos, status, tools, selected, onSelect, outputs }: { task: Task; pos: Pos; status: TaskStatus; tools: { id: string; done: boolean }[]; selected: boolean; onSelect: () => void; outputs: number }) {
  const color = STATUS_COLOR[status] ?? "#94a3b8";
  const running = status === "RUNNING";
  return (
    <motion.button
      type="button"
      onClick={onSelect}
      initial={{ opacity: 0, scale: 0.8 }}
      animate={{ opacity: 1, scale: 1, x: status === "FAILED" ? [0, -6, 6, -4, 4, 0] : 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 20 }}
      className={cn("absolute flex items-stretch overflow-visible rounded-xl text-left", selected && "z-10")}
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
      {/* input / output ports */}
      <span className="absolute -left-[6px] top-1/2 h-3 w-3 -translate-y-1/2 rounded-full border-2 bg-[#0e1019]" style={{ borderColor: color }} />
      <span className="absolute -right-[6px] top-1/2 h-3 w-3 -translate-y-1/2 rounded-full" style={{ background: color }} />
      <span className="relative flex w-12 shrink-0 items-center justify-center rounded-l-xl" style={{ background: `${color}22` }}>
        {running ? (
          <span className="h-6 w-6 animate-spin rounded-full border-2 border-t-transparent" style={{ borderColor: `${color} transparent ${color} ${color}` }} />
        ) : (
          <motion.span key={status} initial={{ scale: 0.3, rotate: -40 }} animate={{ scale: 1, rotate: 0 }} className="text-lg font-bold" style={{ color }}>
            {ICON[status] ?? "●"}
          </motion.span>
        )}
        {status === "WAITING_APPROVAL" && <span className="animate-pulse-ring absolute inset-1 rounded-lg ring-2 ring-amber" />}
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
      <span className="absolute left-0 right-0 top-full mt-1.5 flex flex-wrap gap-1">
        <AnimatePresence>
          {tools.map((t, i) => (
            <motion.span
              key={`${t.id}${i}`}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className="rounded-md px-1.5 py-0.5 font-mono text-[9px]"
              style={{ background: t.done ? "#34d39922" : "#8b5cf633", color: t.done ? "#6ee7b7" : "#ddd6fe" }}
            >
              {t.done ? "✓" : "⟳"} {t.id}
            </motion.span>
          ))}
        </AnimatePresence>
      </span>
    </motion.button>
  );
}

export default function WorkflowCanvas({
  tasks,
  events,
  selected,
  onSelect,
  replayKey,
}: {
  tasks: Task[];
  events: MissionEvent[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Changing this starts a replay of the latest run (e.g. right after you press Run). */
  replayKey: number;
}) {
  const { positions, width, height } = useMemo(() => layout(tasks), [tasks]);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pos>({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const timer = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);

  // Wheel zooms the canvas instead of scrolling the page (React's onWheel is passive).
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) => Math.min(1.8, Math.max(0.35, z * (e.deltaY > 0 ? 0.92 : 1.08))));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const replay = useCallback(() => {
    window.clearTimeout(timer.current);
    const frames = framesFrom(events, tasks);
    if (frames.length < 2) return;
    let i = 0;
    const step = () => {
      setFrame(frames[i]);
      i += 1;
      if (i < frames.length) timer.current = window.setTimeout(step, frames[i]?.pulse ? 520 : 420);
      else timer.current = window.setTimeout(() => setFrame(null), 1400);
    };
    step();
  }, [events, tasks]);

  const lastKey = useRef(replayKey);
  useEffect(() => {
    if (replayKey !== lastKey.current && events.some((e) => e.action === "run_claimed")) {
      lastKey.current = replayKey;
      replay();
    }
  }, [replayKey, events, replay]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Fit the canvas to the container on first layout.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = Math.min(1, (el.clientWidth - 20) / width, (el.clientHeight - 40) / height);
    const z = Math.max(0.6, fit);
    setZoom(z);
    setPan({ x: Math.max(10, (el.clientWidth - width * z) / 2), y: Math.max(10, (el.clientHeight - 40 - height * z) / 2) });
  }, [width, height]);

  const statusOf = (t: Task) => frame?.status[t.id] ?? t.status;
  const playing = frame !== null;

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl" ref={box}>
      {/* dotted n8n-style grid */}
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
          if ((e.target as HTMLElement).closest("button")) return;
          drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
          dragged.current = false;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const dx = e.clientX - drag.current.x;
          const dy = e.clientY - drag.current.y;
          if (Math.abs(dx) + Math.abs(dy) > 4) dragged.current = true;
          setPan({ x: drag.current.px + dx, y: drag.current.py + dy });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onClick={(e) => {
          // A drag ends with a click; only a real click on empty canvas clears the selection.
          if (!dragged.current && !(e.target as HTMLElement).closest("button")) onSelect(null);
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
                      {(flowing || pulsing) && (
                        <circle r={5} fill="#e9d5ff">
                          <animateMotion dur={pulsing ? "0.5s" : "1.4s"} repeatCount={pulsing ? "1" : "indefinite"} path={path} />
                        </circle>
                      )}
                    </g>
                  );
                }),
            )}
          </svg>
          {tasks.map((t) => (
            <Node
              key={t.id}
              task={t}
              pos={positions.get(t.id)!}
              status={statusOf(t)}
              tools={frame?.tools[t.id] ?? []}
              selected={selected === t.id}
              onSelect={() => onSelect(t.id)}
              outputs={t.outputs ? Object.keys(t.outputs).length : 0}
            />
          ))}
        </div>
      </div>
      {/* toolbar + execution log, like n8n's bottom bar */}
      <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-2">
        <div className="glass flex items-center gap-1 rounded-lg p-1">
          <button type="button" className="rounded px-2 py-0.5 text-sm text-slate-300 hover:bg-white/10" onClick={() => setZoom((z) => Math.min(1.8, z * 1.15))} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="rounded px-2 py-0.5 text-sm text-slate-300 hover:bg-white/10" onClick={() => setZoom((z) => Math.max(0.35, z / 1.15))} aria-label="Zoom out">
            −
          </button>
          <button type="button" className="rounded px-2 py-0.5 font-mono text-[11px] text-slate-300 hover:bg-white/10" onClick={() => { setZoom(1); setPan({ x: 20, y: 20 }); }}>
            100%
          </button>
        </div>
        <button
          type="button"
          disabled={!events.some((e) => e.action === "run_claimed")}
          onClick={replay}
          className="glass rounded-lg px-3 py-1.5 text-xs font-semibold text-cyan hover:bg-cyan/10 disabled:cursor-not-allowed disabled:text-slate-600"
          title="Replay the last run from the mission's event log"
        >
          ▶ Replay execution
        </button>
        <AnimatePresence mode="wait">
          {playing && (
            <motion.div key={frame.log} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="glass flex items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-[11px] text-slate-200">
              <span className="h-2 w-2 animate-pulse rounded-full bg-violet" />
              {frame.log}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
