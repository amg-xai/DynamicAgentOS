import { useState } from "react";
import { motion } from "motion/react";
import { api, type StandingMission } from "@/api";
import { useDeck } from "@/lib/deck";
import { useAction, useApi } from "@/lib/hooks";
import { lookOf } from "@/roles";
import {
  Button,
  Empty,
  ErrorBox,
  Field,
  HoldButton,
  inputClass,
  Panel,
  timeAgo,
} from "@/ui";
import KoiPond from "@/components/KoiPond";
import "@/components/koi.css";
import { usePerf } from "@/lib/perf";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function describe(t: StandingMission["trigger"]): string {
  if (t.kind === "interval") return `every ${t.every_minutes} min`;
  if (t.kind === "daily")
    return `daily at ${t.at.slice(0, 5)}${t.weekdays.length && t.weekdays.length < 7 ? ` on ${t.weekdays.map((d) => DAYS[d]).join(", ")}` : ""}`;
  if (t.kind === "once")
    return `once, on ${new Date(t.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
  return `on event “${t.event}”`;
}

function CreateForm({
  roles,
  onCreated,
}: {
  roles: string[];
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState(roles[0] ?? "");
  const [goal, setGoal] = useState("");
  const [kind, setKind] = useState<"interval" | "daily" | "once" | "event">(
    "daily",
  );
  const [onceAt, setOnceAt] = useState(() => {
    const d = new Date(Date.now() + 3_600_000);
    d.setMinutes(0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
  });
  const [every, setEvery] = useState("60");
  const [at, setAt] = useState("07:30");
  const [weekdays, setWeekdays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [event, setEvent] = useState("");
  const [calls, setCalls] = useState("40");
  const [runtime, setRuntime] = useState("300");
  const { busy, error, run } = useAction();
  const trigger =
    kind === "interval"
      ? { kind, every_minutes: Number(every) }
      : kind === "daily"
        ? { kind, at, weekdays }
        : kind === "once"
          ? { kind, at: new Date(onceAt).toISOString() } // your local time, sent as an exact moment
          : { kind, event };
  return (
    <form
      className="grid gap-4 md:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const created = await run(
          () =>
            api.createStanding({
              name,
              role_id: role,
              goal,
              trigger,
              budget: {
                max_tool_calls: Number(calls),
                max_runtime_seconds: Number(runtime),
              },
            }),
          (c) => `Standing mission “${c.name}” created`,
        );
        if (created) {
          setName("");
          setGoal("");
          onCreated();
        }
      }}
    >
      <Field label="Name">
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Morning inbox triage"
          required
        />
      </Field>
      <Field
        label="Role"
        hint="Only roles with an unattended launcher are listed"
      >
        <select
          className={inputClass}
          value={role}
          onChange={(e) => setRole(e.target.value)}
        >
          {roles.map((r) => (
            <option key={r} value={r} className="bg-void">
              {r}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Goal" className="md:col-span-2">
        <input
          className={inputClass}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="Triage my inbox and draft replies"
          required
        />
      </Field>
      <Field label="Trigger">
        <div className="flex gap-2">
          {(["daily", "once", "interval", "event"] as const).map((k) => (
            <Button
              key={k}
              variant={kind === k ? "primary" : "ghost"}
              onClick={() => setKind(k)}
              className="px-3 py-1.5 text-xs"
            >
              {k}
            </Button>
          ))}
        </div>
      </Field>
      <div>
        {kind === "interval" && (
          <Field label="Every (minutes)" hint="At least 15">
            <input
              className={inputClass}
              type="number"
              min={15}
              value={every}
              onChange={(e) => setEvery(e.target.value)}
            />
          </Field>
        )}
        {kind === "daily" && (
          <Field label="At">
            <div className="flex flex-wrap items-center gap-2">
              <input
                className={`${inputClass} w-32`}
                type="time"
                value={at}
                onChange={(e) => setAt(e.target.value)}
              />
              {DAYS.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  onClick={() =>
                    setWeekdays(
                      weekdays.includes(i)
                        ? weekdays.filter((x) => x !== i)
                        : [...weekdays, i].sort(),
                    )
                  }
                  className={`rounded-md px-2 py-1 text-xs ${weekdays.includes(i) ? "bg-[#c8121c] text-[#fbf1e6]" : "bg-white/5 text-slate-400"}`}
                >
                  {d}
                </button>
              ))}
            </div>
          </Field>
        )}
        {kind === "once" && (
          <Field label="On" hint="Runs one time, then stops">
            <input
              className={`${inputClass} w-56`}
              type="datetime-local"
              value={onceAt}
              onChange={(e) => setOnceAt(e.target.value)}
            />
          </Field>
        )}
        {kind === "event" && (
          <Field label="Event name" hint="Fired by the signed webhook">
            <input
              className={inputClass}
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              placeholder="new_email"
            />
          </Field>
        )}
      </div>
      <Field label="Budget: max tool calls">
        <input
          className={inputClass}
          type="number"
          value={calls}
          onChange={(e) => setCalls(e.target.value)}
        />
      </Field>
      <Field label="Budget: max runtime (s)">
        <input
          className={inputClass}
          type="number"
          value={runtime}
          onChange={(e) => setRuntime(e.target.value)}
        />
      </Field>
      <div className="space-y-3 md:col-span-2">
        <ErrorBox error={error} />
        <Button variant="primary" type="submit" disabled={busy || !role}>
          Create standing mission
        </Button>
      </div>
    </form>
  );
}

export default function Autopilot() {
  const deck = useDeck();
  const { lite } = usePerf();
  const standing = useApi(() => api.standing(), [], 5000);
  const { busy, error, run } = useAction();
  const [killed, setKilled] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const reload = () => {
    void standing.reload();
    deck.refresh();
  };
  const act = async (fn: () => Promise<unknown>, message: string) => {
    await run(fn, message);
    reload();
  };
  const items = standing.data?.items ?? [];
  const anyRunning = items.some((i) => i.running || i.standing.enabled);

  const runningCount = items.filter((i) => i.running).length;
  const activeCount = items.filter((i) => i.standing.enabled).length;

  return (
    <div className="space-y-8">
      <KoiPond word="Autopilot" still={lite}>
        <span className="ap-kicker">Standing missions</span>
        <div className="ap-top">
          <HoldButton
            variant="danger"
            ms={1500}
            disabled={!anyRunning}
            className="ap-kill"
            onConfirm={() =>
              void run(
                async () => {
                  const result = await api.killAll();
                  return result;
                },
                (r) => ({
                  title: "Kill switch engaged",
                  body: `Stopped ${r.killed.length} run(s); every standing mission is disabled.`,
                }),
              )
                .then(
                  (r) =>
                    r &&
                    setKilled(
                      `Kill switch: stopped ${r.killed.length} run(s) and disabled every standing mission.`,
                    ),
                )
                .finally(reload)
            }
          >
            ⏻ KILL ALL
          </HoldButton>
          <small>Hold 1.5 s to stop every run</small>
        </div>
        <div className="ap-foot">
          <p>
            Missions that run on their own: on a schedule, on an event, inside
            the budget you set.
          </p>
          <b>AgentOS</b>
        </div>
        <div className="ap-stats">
          <div>
            <strong>{items.length}</strong>
            <span>standing</span>
          </div>
          <div>
            <strong>{activeCount}</strong>
            <span>enabled</span>
          </div>
          <div>
            <strong>{runningCount}</strong>
            <span>running</span>
          </div>
        </div>
      </KoiPond>
      {killed && (
        <div className="rounded-xl bg-bad/10 px-4 py-3 text-sm text-rose-200">
          {killed}
        </div>
      )}
      <ErrorBox error={error ?? standing.error} />
      <div className="grid gap-3">
        {items.length === 0 && !standing.loading && (
          <Empty>
            No standing missions yet. Create one below, or start a price watch
            from Shopping.
          </Empty>
        )}
        {items.map(({ standing: s, running }, i) => {
          const look = lookOf(s.role_id);
          return (
            <motion.div
              key={s.id}
              initial={lite ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
              className="ap-card"
              data-paused={!s.enabled || undefined}
            >
              <div className="ap-dot" data-running={running || undefined}>
                {look.glyph}
              </div>
              <div className="min-w-0 flex-1">
                <div className="ap-name">
                  {s.name}
                  {running && <span className="ap-tag">running</span>}
                  {!s.enabled && (
                    <span className="ap-tag" data-muted>
                      paused
                    </span>
                  )}
                </div>
                <div className="ap-goal">{s.goal}</div>
                <div className="ap-meta">
                  {s.role_id} · {describe(s.trigger)} · ran {s.run_count}× ·
                  last {timeAgo(s.last_run_at)}
                  {s.last_outcome ? ` · ${s.last_outcome}` : ""}
                </div>
                {s.last_error && <div className="ap-err">{s.last_error}</div>}
              </div>
              <div className="ap-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () => api.toggleStanding(s.id, !s.enabled),
                      s.enabled ? `Paused “${s.name}”` : `Enabled “${s.name}”`,
                    )
                  }
                >
                  {s.enabled ? "Pause" : "Enable"}
                </button>
                <button
                  type="button"
                  disabled={busy || running}
                  onClick={() =>
                    void act(
                      () => api.triggerStanding(s.id),
                      `Triggered “${s.name}”: a run is starting`,
                    )
                  }
                >
                  Run now
                </button>
                {running && (
                  <button
                    type="button"
                    data-danger
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => api.killStanding(s.id),
                        `Killed the running “${s.name}”`,
                      )
                    }
                  >
                    Kill
                  </button>
                )}
                {confirmDelete === s.id ? (
                  <>
                    <button
                      type="button"
                      data-danger
                      disabled={busy}
                      onClick={() =>
                        void act(
                          () => api.deleteStanding(s.id),
                          `Deleted “${s.name}”`,
                        )
                      }
                    >
                      Confirm delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(null)}
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDelete(s.id)}
                  >
                    Delete
                  </button>
                )}
              </div>
            </motion.div>
          );
        })}
      </div>
      {standing.data && (
        <Panel title="New standing mission">
          <CreateForm
            roles={standing.data.supported_roles}
            onCreated={reload}
          />
        </Panel>
      )}
    </div>
  );
}
