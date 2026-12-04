import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ShoppingRun, StoreComparison } from "@/food/FoodResult";
import { AnimatePresence, motion } from "motion/react";
import { api, get, post, type ActionApproval, type Mission, type MissionEvent, type Task } from "@/api";
import ArtifactViewer from "@/components/ArtifactViewer";
import { Bridge, Coach, Compass } from "@/components/Viaduct";
import "@/components/wayfinder.css";
import WorkflowCanvas, { type Playback } from "@/components/WorkflowCanvas";
import { useDeck } from "@/lib/deck";
import { useAction, useApi, useDebounced } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { lookOf } from "@/roles";
import { Button, ErrorBox, JsonView, Mono, Panel, ScreenTitle, STATUS_COLOR, StatusPill, timeAgo } from "@/ui";

const MissionGraph = lazy(() => import("@/three/MissionGraph"));

// The status filters, shown as the masthead's dot-separated links.
const STOPS: [string, string][] = [
  ["", "All"],
  ["RUNNING", "Running"],
  ["WAITING_APPROVAL", "Awaiting approval"],
  ["READY", "Ready"],
  ["PENDING", "Pending"],
  ["BLOCKED", "Blocked"],
  ["COMPLETED", "Completed"],
  ["FAILED", "Failed"],
  ["CANCELLED", "Cancelled"],
];
const TONE: Record<string, string> = {
  COMPLETED: "#2f6b3a",
  FAILED: "#a3261b",
  WAITING_APPROVAL: "#9a5d00",
  RUNNING: "#1f4f8a",
  BLOCKED: "#8a3b12",
};

function MissionList() {
  const deck = useDeck();
  const { lite } = usePerf();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  const q = useDebounced(query.trim(), 300);
  const params = `${q ? `&query=${encodeURIComponent(q)}` : ""}${role ? `&role_id=${role}` : ""}${status ? `&status=${status}` : ""}`;
  const { data, error, loading } = useApi(() => api.missions(params), [params], 10_000);
  const filtered = Boolean(q || role || status);
  return (
    <div>
      <section className="wf-hero" data-still={lite || undefined}>
        <header className="wf-mast">
          <Compass className="wf-compass" />
          <h1 className="wf-word wf-serif">missions</h1>
          <p className="wf-tag">The scenic route from goal to done. Plan, run and review every mission, stop by stop.</p>
          <ul className="wf-nav" aria-label="Filter by status">
            {STOPS.map(([value, label]) => (
              <li key={value}>
                <button type="button" aria-pressed={status === value} onClick={() => setStatus(value)}>
                  {label}
                </button>
              </li>
            ))}
          </ul>
          <p className="wf-small">
            © {new Date().getFullYear()} AgentOS · {data ? `${data.length}${data.length === 100 ? "+" : ""} ${filtered ? "matching" : "on the road"}` : "loading the log"}
          </p>
        </header>
        <div className="wf-coach">
          <div className="wf-bob">
            <Coach />
          </div>
        </div>
        <Bridge />
      </section>
      <div className="wf-tools">
        <input placeholder="Search goals…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search missions" />
        <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by role">
          <option value="">All roles</option>
          {deck.roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={error} />
      {!loading && data?.length === 0 && <div className="wf-empty">No missions match. Launch one from Command or Roles.</div>}
      <div className="grid gap-3">
        {data?.map((m, i) => {
          const done = m.tasks.filter((t) => t.status === "COMPLETED").length;
          const look = lookOf(m.role_id);
          return (
            <motion.button
              key={m.id}
              type="button"
              initial={lite ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: Math.min(i * 0.03, 0.4) }}
              onClick={() => go("missions", m.id)}
              className="wf-row"
            >
              <span className="wf-seal">{look.glyph}</span>
              <span className="min-w-0 flex-1">
                <span className="wf-goal wf-serif">{m.goal}</span>
                <span className="wf-route">
                  <span className="wf-stops" aria-label={`${done} of ${m.tasks.length} tasks done`}>
                    {m.tasks.map((t) => (
                      <i key={t.id} data-done={t.status === "COMPLETED" || undefined} />
                    ))}
                  </span>
                  <span className="wf-meta">
                    {done}/{m.tasks.length} · {m.role_id} · {timeAgo(m.updated_at)}
                  </span>
                </span>
              </span>
              <span className="wf-status" style={{ ["--tone" as string]: TONE[m.status] ?? "#1f3427" }}>
                {m.status.replaceAll("_", " ").toLowerCase()}
              </span>
            </motion.button>
          );
        })}
      </div>
    </div>
  );
}

function Stepper({ tasks, selected, onSelect }: { tasks: Task[]; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <ol className="flex flex-wrap items-center gap-y-3">
      {tasks.map((t, i) => {
        const color = STATUS_COLOR[t.status] ?? "#94a3b8";
        return (
          <li key={t.id} className="flex items-center">
            <button
              type="button"
              onClick={() => onSelect(t.id)}
              className="flex items-center gap-2 rounded-full px-3 py-1.5 text-xs ring-1 transition"
              style={{ color, background: selected === t.id ? `${color}26` : "transparent", boxShadow: `inset 0 0 0 1px ${color}55` }}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-bold text-void" style={{ background: color }}>
                {t.status === "COMPLETED" ? "✓" : i + 1}
              </span>
              <span className="text-slate-200">{t.title}</span>
            </button>
            {i < tasks.length - 1 && <span className="mx-1 h-px w-6 bg-white/15" />}
          </li>
        );
      })}
    </ol>
  );
}

/** Once staged (and not denied or failed), a follow-up cannot be staged twice. */
function StageButton({ label, staged, disabled, onClick }: { label: string; staged: boolean; disabled: boolean; onClick: () => void }) {
  if (staged)
    return (
      <button type="button" onClick={() => go("approvals")} className="rounded-xl px-2.5 py-1 text-xs font-semibold text-ok ring-1 ring-ok/40 hover:bg-ok/10" title="Already staged: open Approvals">
        ✓ {label} staged
      </button>
    );
  return (
    <Button className="px-2.5 py-1 text-xs" disabled={disabled} onClick={onClick}>
      Stage {label}
    </Button>
  );
}

/** Follow-up actions that only exist after a mission's review was approved. */
function FollowUps({ mission }: { mission: Mission }) {
  const deck = useDeck();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const [emails, setEmails] = useState<string[]>([]);
  // Actions already staged from this mission (denied/failed ones may be staged again).
  const existing = useApi(() => get<ActionApproval[]>(`/actions?mission_id=${mission.id}`), [mission.id]);
  const artifacts = useApi(() => api.artifacts(mission.id), [mission.id]);
  if (mission.status !== "COMPLETED") return null;
  const live = (existing.data ?? []).filter((a) => a.status !== "DENIED" && a.status !== "FAILED");
  const has = (tool: string, match: (inputs: Record<string, unknown>) => boolean) => live.some((a) => a.tool_id === tool && match(a.inputs));
  const outputs = (id: string) => (mission.tasks.find((t) => t.id === id)?.outputs ?? {}) as Record<string, unknown>;
  const stage = async (path: string, body: unknown, label: string) => {
    const result = await run(
      () => post(path, body),
      () => ({ title: `${label} staged for approval`, body: "Nothing has been sent yet.", action: { label: "Open Approvals", run: () => go("approvals") } }),
    );
    if (result) {
      setDone(`${label} staged. Approve it in the Approvals inbox.`);
      deck.refresh();
    }
    await existing.reload();
  };

  let content: ReactNode = null;
  if (mission.planning?.contract === "mail_triage_v1") {
    const messages = (outputs("summarize").messages ?? []) as { id: string; thread_id: string; sender: string; subject: string; suspicious: boolean }[];
    const drafts = new Set(((outputs("draft").drafts ?? []) as { email_id: string }[]).map((d) => d.email_id));
    const events = new Set(((outputs("tasks").calendar_suggestions ?? []) as { email_id: string }[]).map((e) => e.email_id));
    content = (
      <ul className="divide-y divide-white/5">
        {messages.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-2 py-2.5">
            <span className="min-w-0 flex-1 text-sm">
              <span className="text-slate-200">{m.subject}</span> <Mono>{m.sender}</Mono>
              {m.suspicious && <span className="ml-2 rounded bg-bad/20 px-1.5 text-[11px] text-rose-300">suspicious: no actions</span>}
            </span>
            {!m.suspicious && (
              <>
                {drafts.has(m.id) && (
                  <StageButton
                    label="reply"
                    staged={has("gmail_send", (i) => i.thread_id === m.thread_id)}
                    disabled={busy}
                    onClick={() => void stage(`/workflows/mail/${mission.id}/stage`, { kind: "send_draft", email_id: m.id }, "Reply")}
                  />
                )}
                {events.has(m.id) && (
                  <StageButton
                    label="event"
                    staged={has("calendar_create_event", (i) => String(i.description ?? "").includes(`(subject: ${m.subject}`))}
                    disabled={busy}
                    onClick={() => void stage(`/workflows/mail/${mission.id}/stage`, { kind: "calendar_event", email_id: m.id }, "Calendar event")}
                  />
                )}
                <StageButton
                  label="archive"
                  staged={has("gmail_archive", (i) => i.message_id === m.id)}
                  disabled={busy}
                  onClick={() => void stage(`/workflows/mail/${mission.id}/stage`, { kind: "archive", email_id: m.id }, "Archive")}
                />
              </>
            )}
          </li>
        ))}
      </ul>
    );
  } else if (mission.planning?.contract === "home_v1") {
    const proposals = (outputs("energy").proposals ?? []) as { entity_id: string; domain: string; service: string; reason: string }[];
    content = proposals.length ? (
      <ul className="divide-y divide-white/5">
        {proposals.map((p) => (
          <li key={p.entity_id} className="flex flex-wrap items-center gap-2 py-2.5">
            <span className="min-w-0 flex-1 text-sm text-slate-200">
              <Mono>
                {p.domain}.{p.service}
              </Mono>{" "}
              {p.entity_id}: <span className="text-slate-400">{p.reason}</span>
            </span>
            <StageButton
              label="action"
              staged={has("ha_call_service", (i) => i.entity_id === p.entity_id)}
              disabled={busy}
              onClick={() => void stage(`/workflows/home/${mission.id}/stage`, { entity_id: p.entity_id }, "Device action")}
            />
          </li>
        ))}
      </ul>
    ) : (
      <div className="text-sm text-slate-500">No device proposals in this plan.</div>
    );
  } else if (mission.planning?.contract === "food_v1") {
    const shopping = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("shop") === "1";
    content = (
      <div className="space-y-3 text-sm">
        <StoreComparison mission={mission} sites={deck.sites} />
        <ShoppingRun mission={mission} sites={deck.sites} highlight={shopping} />
      </div>
    );
  } else if (mission.planning?.contract === "exam_prep_v1" || mission.planning?.contract === "study_schedule_v1") {
    // Study plans: the sessions go on your Google Calendar (one approval), exam reminders are
    // scheduled in AgentOS, and partner emails are optional. Approving the plan already staged
    // the calendar step; it can be staged again here if that was denied or failed.
    const exam = mission.planning.contract === "exam_prep_v1";
    const drafts = exam ? ((outputs("followups").emails ?? []) as { to: string; subject: string }[]) : [];
    const calendarPath = exam ? `/workflows/exam-prep/${mission.id}/apply` : `/workflows/scheduler/${mission.id}/calendar`;
    const calendarBody = exam ? { reminders: false, calendar: true, emails: [] } : {};
    const ics = (artifacts.data ?? []).find((a) => a.name === "timetable.ics");
    content = (
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <StageButton
            label="Add sessions to Google Calendar"
            staged={has("calendar_create_events", () => true)}
            disabled={busy}
            onClick={() => void stage(calendarPath, calendarBody, "Calendar sessions")}
          />
          {ics && (
            <a href={`/artifacts/${ics.id}/content`} download="timetable.ics" className="text-xs text-cyan hover:underline">
              Download timetable.ics
            </a>
          )}
        </div>
        <p className="text-xs text-slate-500">
          Approve the calendar step in Approvals and the sessions are written to your Google Calendar (live mode). In offline demo mode nothing reaches your
          calendar: import timetable.ics in Google Calendar (Settings, Import) instead.
        </p>
        {drafts.length > 0 && (
          <div className="space-y-2 border-t border-white/5 pt-3">
            {drafts.map((d) => (
              <label key={d.to} className="flex items-center gap-2 text-slate-200">
                <input type="checkbox" className="accent-cyan" checked={emails.includes(d.to)} onChange={(e) => setEmails(e.target.checked ? [...emails, d.to] : emails.filter((x) => x !== d.to))} />
                Email {d.to}: <span className="text-slate-400">{d.subject}</span>
              </label>
            ))}
            <Button disabled={busy || !emails.length} onClick={() => void stage(`/workflows/exam-prep/${mission.id}/apply`, { reminders: false, calendar: false, emails }, "Emails")}>
              Stage emails
            </Button>
          </div>
        )}
      </div>
    );
  }
  if (!content) return null;
  return (
    <Panel title={mission.planning?.contract === "food_v1" ? "Get your groceries" : "Next steps (each needs your approval)"}>
      {content}
      {done && (
        <div className="mt-3 text-sm text-ok">
          {done}{" "}
          <button type="button" className="underline" onClick={() => go("approvals")}>
            Open Approvals
          </button>
        </div>
      )}
      <ErrorBox error={error} className="mt-3" />
    </Panel>
  );
}

function MissionView({ id }: { id: string }) {
  const { lite } = usePerf();
  const deck = useDeck();
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"workflow" | "3d">("workflow");
  const [play, setPlay] = useState<Playback | null>(null);
  const [live, setLive] = useState(false);
  const [streamed, setStreamed] = useState<MissionEvent[]>([]);
  const stream = useRef<EventSource | null>(null);
  const mission = useApi(() => api.mission(id), [id], 4000);
  const events = useApi(() => api.events(id), [id], 4000);
  const artifacts = useApi(() => api.artifacts(id), [id, mission.data?.version], undefined);
  const { busy, error, run } = useAction();
  // The stored log plus anything pushed live by the stream, once each, in order.
  const log = useMemo(() => {
    const bySeq = new Map<number, MissionEvent>();
    for (const e of [...(events.data ?? []), ...streamed]) bySeq.set(e.sequence, e);
    return [...bySeq.values()].sort((a, b) => a.sequence - b.sequence);
  }, [events.data, streamed]);
  useEffect(() => () => stream.current?.close(), []);
  const m = mission.data;
  if (!m) return <div className="py-20 text-center"><ErrorBox error={mission.error} />{!mission.error && <span className="font-mono text-sm text-slate-500">Loading mission…</span>}</div>;
  const task = m.tasks.find((t) => t.id === selected) ?? null;
  const runnable = !["COMPLETED", "CANCELLED", "WAITING_APPROVAL", "RUNNING"].includes(m.status);
  const runIt = async () => {
    // Open the live stream first so every step the run records animates as it lands.
    const after = log.length ? log[log.length - 1].sequence : 0;
    stream.current?.close();
    setStreamed([]);
    const source = new EventSource(`/missions/${m.id}/stream?after=${after}`);
    stream.current = source;
    source.addEventListener("mission_event", (e) => {
      const event = JSON.parse((e as MessageEvent<string>).data) as MissionEvent;
      setStreamed((prev) => [...prev, event]);
    });
    const finish = () => {
      source.close();
      setLive(false);
      void events.reload();
    };
    source.addEventListener("end", finish);
    source.addEventListener("timeout", finish);
    setLive(true);
    setPlay({ from: after + 1, key: Date.now() });
    const updated = await run(
      () => api.run(m),
      (result) => {
        const done = result.tasks.filter((t) => t.status === "COMPLETED").length;
        if (result.status === "WAITING_APPROVAL")
          return { title: "Mission ran: waiting for your approval", body: `${done}/${result.tasks.length} tasks done. Review the evidence before anything is applied.`, action: { label: "Review now", run: () => go("approvals") } };
        if (result.status === "FAILED") return { title: "Mission stopped with a failure", body: result.tasks.find((t) => t.error)?.error ?? "See the failed node." };
        return { title: `Mission ${result.status.toLowerCase().replaceAll("_", " ")}`, body: `${done}/${result.tasks.length} tasks completed.` };
      },
    );
    await Promise.all([mission.reload(), events.reload()]);
    // The stream ends by itself once the mission settles; this is only a safety net.
    window.setTimeout(() => {
      if (stream.current === source) finish();
    }, 3000);
    if (updated) deck.refresh();
  };

  return (
    <div className="space-y-6">
      <button type="button" onClick={() => go("missions")} className="text-xs text-cyan hover:underline">
        ← All missions
      </button>
      <ScreenTitle kicker={`${m.role_id} mission · v${m.version}`} title={m.goal.length > 70 ? `${m.goal.slice(0, 70)}…` : m.goal}>
        <div className="flex items-center gap-3">
          <StatusPill status={m.status} className="text-sm" />
          {m.status === "WAITING_APPROVAL" && (
            <Button variant="amber" onClick={() => go("approvals")}>
              Review now
            </Button>
          )}
          {runnable && (
            <Button variant="primary" disabled={busy} onClick={() => void runIt()}>
              {busy ? "Running…" : "Run mission"}
            </Button>
          )}
        </div>
      </ScreenTitle>
      <ErrorBox error={error} />
      <Panel>
        <Stepper tasks={m.tasks} selected={selected} onSelect={setSelected} />
      </Panel>
      <div className="grid gap-6">
        <div className="glass relative overflow-hidden rounded-2xl">
          {view === "workflow" ? (
            <WorkflowCanvas
              tasks={m.tasks}
              events={log}
              selected={selected}
              onSelect={setSelected}
              play={play}
              live={live}
              linksOpen={m.status === "COMPLETED"}
              sites={deck.sites}
              role={m.role_id}
              lite={lite}
            />
          ) : lite ? (
            <div className="flex h-[460px] items-center justify-center p-6 text-center text-sm text-slate-500">3D graph is off in Performance mode. Use the workflow view.</div>
          ) : (
            <div className="h-[460px]">
              <Suspense fallback={<div className="flex h-full items-center justify-center font-mono text-xs text-slate-500">Booting 3D graph…</div>}>
                <MissionGraph tasks={m.tasks} selected={selected} onSelect={setSelected} running={busy || m.status === "RUNNING"} />
              </Suspense>
            </div>
          )}
          <div className="absolute right-3 top-3 z-10 flex gap-1 rounded-lg bg-black/50 p-1">
            {(["workflow", "3d"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)} className={`rounded-md px-2.5 py-1 text-xs font-semibold ${view === v ? "bg-cyan text-void" : "text-slate-300 hover:bg-white/10"}`}>
                {v === "workflow" ? "Workflow" : "3D graph"}
              </button>
            ))}
          </div>
          <div className="pointer-events-none absolute left-4 top-3 font-mono text-[10px] uppercase tracking-[0.3em] text-slate-500">
            {view === "workflow" ? "Drag to pan · scroll to zoom · click a node" : "Drag to orbit · click a node"}
          </div>
          {busy && (
            <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-violet/20">
              <div className="h-full w-1/3 animate-[dash-scan_1s_linear_infinite] bg-violet" />
            </div>
          )}
        </div>
        <Panel title={task ? task.title : "Task detail"}>
          <AnimatePresence mode="wait">
            {task ? (
              <motion.div key={task.id} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill status={task.status} />
                  <Mono>agent {task.agent_id}</Mono>
                  <Mono>· attempts {task.attempts}</Mono>
                  {task.review_required && <span className="rounded bg-amber/15 px-1.5 text-[11px] text-amber">human review</span>}
                </div>
                {task.error && <ErrorBox error={task.error} />}
                {m.planning && (m.planning as { objectives?: Record<string, string> }).objectives?.[task.id] && (
                  <p className="text-sm text-slate-400">{(m.planning as { objectives?: Record<string, string> }).objectives?.[task.id]}</p>
                )}
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Outputs</div>
                {task.outputs ? <JsonView value={task.outputs} className="max-h-72" /> : <div className="text-sm text-slate-500">Not produced yet.</div>}
              </motion.div>
            ) : (
              <motion.div key="none" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-3 text-sm text-slate-400">
                <p>{m.planning?.rationale ?? "Select a task to inspect it."}</p>
                {m.planning?.constraints?.length ? (
                  <ul className="space-y-1.5">
                    {m.planning.constraints.map((c) => (
                      <li key={c} className="flex gap-2">
                        <span className="text-cyan">◆</span>
                        {c}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </motion.div>
            )}
          </AnimatePresence>
        </Panel>
      </div>
      {m.planning?.contract === "food_v1" && m.status !== "COMPLETED" && (m.tasks.find((t) => t.id === "cart")?.outputs?.comparison as unknown[] | undefined)?.length ? (
        <Panel title="Why this store">
          <StoreComparison mission={m} sites={deck.sites} />
          <p className="mt-2 text-xs text-slate-500">Approve the review and the store opens with your first item already searched, then a shopping run guides you item by item.</p>
        </Panel>
      ) : null}
      <FollowUps mission={m} />
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Evidence">
          {artifacts.data && <ArtifactViewer key={artifacts.data.map((a) => a.id).join()} artifacts={artifacts.data} />}
        </Panel>
        <Panel title="Event timeline">
          <ul className="max-h-[32rem] space-y-2 overflow-auto pr-1">
            <AnimatePresence initial={false}>
              {[...log].reverse().map((e) => (
                <motion.li key={e.sequence} layout initial={{ opacity: 0, y: -10, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} className="rounded-xl bg-white/[0.03] px-3 py-2 ring-1 ring-white/5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm text-slate-200">{e.action.replaceAll("_", " ")}</span>
                    <Mono>#{e.sequence}</Mono>
                  </div>
                  <Mono>
                    {e.actor}
                    {e.task_id ? ` · ${e.task_id}` : ""} · {timeAgo(e.timestamp)}
                  </Mono>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </Panel>
      </div>
    </div>
  );
}

export default function Missions({ missionId }: { missionId: string | null }) {
  return missionId ? <MissionView id={missionId} /> : <MissionList />;
}
