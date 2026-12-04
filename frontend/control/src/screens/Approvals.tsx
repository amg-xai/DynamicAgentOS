// The approvals inbox. Approve is always press-and-hold, the exact digest is visible and sent
// back, and nothing is ever approved automatically.
import { useState, type ReactNode } from "react";
import {
  isStudyPlan,
  prepareActionTab,
  prepareApprovalTab,
  siteFor,
} from "@/lib/approvalSites";
import { AnimatePresence, motion } from "motion/react";
import {
  api,
  ApiError,
  get,
  post,
  type ActionApproval,
  type Approval,
  type Mission,
} from "@/api";
import ArtifactViewer from "@/components/ArtifactViewer";
import CartEditor from "@/components/CartEditor";
import Followups from "@/components/Followups";
import { actsAfterApproval, runFollowUps, shownPlan } from "@/lib/followups";
import { fillsCart } from "@/lib/cartBot";
import ElectricBorder from "@/components/rb/ElectricBorder";
import { useDeck } from "@/lib/deck";
import { useFeedback } from "@/lib/feedback";
import { useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { lookOf } from "@/roles";
import {
  Button,
  Empty,
  ErrorBox,
  HoldButton,
  JsonView,
  Mono,
  Panel,
  ScreenTitle,
  StatusPill,
  timeAgo,
} from "@/ui";

// A 409 says why (for example, already decided elsewhere); the list refreshes itself after it.
const conflictText = (e: unknown) =>
  e instanceof ApiError && e.status === 409
    ? `${e.message.replace(/\.$/, "")}. The list has been refreshed.`
    : e instanceof Error
      ? e.message
      : String(e);

function Glow({
  children,
  color = "#ffb020",
}: {
  children: ReactNode;
  color?: string;
}) {
  const { lite } = usePerf();
  if (lite)
    return <div className="rounded-2xl ring-1 ring-amber/40">{children}</div>;
  return (
    <ElectricBorder
      color={color}
      speed={0.8}
      chaos={0.4}
      thickness={1.5}
      borderRadius={18}
      glow={0.7}
    >
      {children}
    </ElectricBorder>
  );
}

function Digest({ value }: { value: string }) {
  return (
    <div className="rounded-xl bg-black/40 px-3 py-2">
      <div className="text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">
        You are approving digest
      </div>
      <div className="mt-1 break-all font-mono text-xs text-amber">{value}</div>
    </div>
  );
}

function Decision({
  onApprove,
  onDeny,
  label,
}: {
  onApprove: () => Promise<string>;
  onDeny: () => Promise<string>;
  label: string;
}) {
  const notify = useFeedback();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await fn();
      notify({ kind: "ok", title: outcome });
    } catch (e) {
      setError(conflictText(e));
      notify({
        kind: "error",
        title: "Decision not recorded",
        body: conflictText(e),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <ErrorBox error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <HoldButton disabled={busy} onConfirm={() => void act(onApprove)}>
          Hold to {label}
        </HoldButton>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void act(onDeny)}
        >
          Deny
        </Button>
        <span className="text-xs text-slate-500">
          Hold for 1.5 s (mouse, Space or Enter)
        </span>
      </div>
    </div>
  );
}

function ResultReview({
  mission,
  onDone,
}: {
  mission: Mission;
  onDone: () => void;
}) {
  const approvals = useApi(
    () => api.approvals(mission.id),
    [mission.id, mission.version],
  );
  const artifacts = useApi(
    () => api.artifacts(mission.id),
    [mission.id, mission.version],
  );
  const pending =
    approvals.data?.filter((a: Approval) => a.status === "PENDING") ?? [];
  const look = lookOf(mission.role_id);
  // A result written by an older AgentOS cannot be approved; it is checked before you hold,
  // and the card offers to plan it again instead.
  const checks = useApi(
    () =>
      Promise.all(
        pending.map((a) =>
          get<{ approvable: boolean; problem: string | null }>(
            `/approvals/${a.id}/check`,
          ).then((c) => [a.id, c] as const),
        ),
      ),
    [pending.map((a) => a.id).join(",")],
  );
  const [failedOld, setOutdated] = useState(false);
  const isOutdated = (a: Approval) =>
    failedOld ||
    (checks.data?.find(([id]) => id === a.id)?.[1].problem ?? "").includes(
      "older version of AgentOS",
    );
  const notify = useFeedback();
  const planAgain = async (a: Approval) => {
    try {
      const current = await api.mission(mission.id);
      await api.decide(a, current.version, "deny");
    } catch {
      // already cleared elsewhere: still open the form
    }
    onDone();
    notify({
      kind: "info",
      title: "Plan it again",
      body: "The old result was cleared. Check the details and launch.",
    });
    go("roles", mission.role_id, { goal: mission.goal });
  };
  return (
    <>
      {pending.map((a) => (
        <motion.div
          key={a.id}
          layout
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.9, filter: "blur(10px)" }}
        >
          <Glow>
            <div className="glass space-y-4 rounded-2xl p-5">
              <div className="flex flex-wrap items-center gap-3">
                <span
                  className="rounded-md px-2 py-0.5 text-xs font-bold text-void"
                  style={{ background: look.color }}
                >
                  {mission.role_id}
                </span>
                <span className="font-semibold text-white">Result review</span>
                <Mono>
                  task {a.task_id} · {timeAgo(a.created_at)}
                </Mono>
                <button
                  type="button"
                  onClick={() => go("missions", mission.id)}
                  className="ml-auto text-xs text-cyan hover:underline"
                >
                  Open mission →
                </button>
              </div>
              <div className="text-lg text-slate-100">{mission.goal}</div>
              {artifacts.data && (
                <ArtifactViewer
                  artifacts={artifacts.data.filter(
                    (x) =>
                      a.payload.artifact_refs.length === 0 ||
                      a.payload.artifact_refs.includes(x.id) ||
                      x.task_id === a.task_id,
                  )}
                />
              )}
              <details className="text-sm text-slate-400">
                <summary className="cursor-pointer select-none">
                  Exact reviewed outputs
                </summary>
                <JsonView value={a.payload.outputs} className="mt-2" />
              </details>
              <CartEditor mission={mission} />
              <Followups mission={mission} />
              <Digest value={a.payload_digest} />
              <OpensOn mission={mission} />
              {isOutdated(a) && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-cyan/30 bg-cyan/5 px-4 py-3 text-sm text-slate-200">
                  <span>
                    This result was made by an older version of AgentOS, so it
                    can't be approved. One click plans it again with the same
                    goal.
                  </span>
                  <Button variant="primary" onClick={() => void planAgain(a)}>
                    Plan it again
                  </Button>
                </div>
              )}
              {!isOutdated(a) && (
                <Decision
                  label="approve result"
                  onApprove={async () => {
                    // Open the result's site now (within your press); it loads with the details
                    // filled in once the approval is recorded, and closes if approval fails.
                    // Roles whose agent acts by itself (Trip, Home, Mail) open no site: the
                    // same approval carries out the actions listed on the card.
                    const acts =
                      actsAfterApproval(mission) &&
                      (shownPlan(mission.id)?.followups.length ?? 0) > 0;
                    const store = acts
                      ? { approved: () => undefined, failed: () => undefined }
                      : prepareApprovalTab(mission);
                    try {
                      // Bind to the mission as it is now; the digest still pins what you reviewed.
                      const current = await api.mission(mission.id);
                      const updated = await api.decide(
                        a,
                        current.version,
                        "approve",
                      );
                      store.approved();
                      if (acts) {
                        const did = await runFollowUps(mission.id).catch(
                          (e: unknown) =>
                            `Approved, but the follow-ups did not run: ${e instanceof Error ? e.message : String(e)}`,
                        );
                        onDone();
                        return `Result approved. ${did ?? ""}`.trim();
                      }
                      onDone();
                      return `Result approved: mission is ${updated.status.toLowerCase().replaceAll("_", " ")}`;
                    } catch (e) {
                      store.failed();
                      if (e instanceof ApiError && e.status === 409) {
                        if (e.message.includes("older version of AgentOS"))
                          setOutdated(true);
                        else onDone();
                      }
                      throw e;
                    }
                  }}
                  onDeny={async () => {
                    try {
                      const current = await api.mission(mission.id);
                      await api.decide(a, current.version, "deny");
                    } catch (e) {
                      if (e instanceof ApiError && e.status === 409) onDone();
                      throw e;
                    }
                    onDone();
                    return "Result denied: nothing will be applied";
                  }}
                />
              )}
            </div>
          </Glow>
        </motion.div>
      ))}
      <ErrorBox error={approvals.error} />
    </>
  );
}

// Edits in progress, by action id: a card rebuilt mid-edit (performance mode switching its
// frame) gets your unsaved text back instead of losing it.
const emailDrafts = new Map<
  string,
  { to: string; subject: string; body: string }
>();

// A new email reads as an email: who it goes to, the subject and the exact body. Edit changes
// any of them before it is sent: the edited email replaces this one and waits for approval again.
function EmailPreview({
  action,
  editing,
  setEditing,
  onSaved,
}: {
  action: ActionApproval;
  editing: boolean;
  setEditing: (on: boolean) => void;
  onSaved: () => void;
}) {
  const inputs = action.inputs;
  const text = (k: string) =>
    typeof inputs[k] === "string" ? (inputs[k] as string) : "";
  const kept = emailDrafts.get(action.id);
  const [to, setToState] = useState(kept?.to ?? text("to"));
  const [subject, setSubjectState] = useState(kept?.subject ?? text("subject"));
  const [body, setBodyState] = useState(kept?.body ?? text("body"));
  const keep = (next: Partial<{ to: string; subject: string; body: string }>) =>
    emailDrafts.set(action.id, { to, subject, body, ...next });
  const setTo = (v: string) => (keep({ to: v }), setToState(v));
  const setSubject = (v: string) => (keep({ subject: v }), setSubjectState(v));
  const setBody = (v: string) => (keep({ body: v }), setBodyState(v));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field =
    "w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-slate-100 outline-none focus:border-cyan";
  const valid =
    /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(to.trim()) &&
    subject.trim() !== "" &&
    body.trim() !== "";
  if (!editing) {
    return (
      <div className="rounded-xl border border-white/10 bg-black/30 p-4 text-sm">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-slate-400">
              To: <span className="text-slate-100">{text("to")}</span>
            </div>
            <div className="mt-1 text-slate-400">
              Subject:{" "}
              <span className="font-semibold text-slate-100">
                {text("subject")}
              </span>
            </div>
          </div>
          <Button
            onClick={() => setEditing(true)}
            aria-label="Edit this email before sending"
          >
            Edit
          </Button>
        </div>
        <pre className="mt-3 whitespace-pre-wrap font-sans leading-relaxed text-slate-200">
          {text("body")}
        </pre>
      </div>
    );
  }
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(`/mail/emails/${action.id}/edit`, {
        payload_digest: action.payload_digest,
        to: to.trim(),
        subject,
        body,
      });
      emailDrafts.delete(action.id);
      setEditing(false);
      onSaved();
    } catch (e) {
      setError(conflictText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-xl border border-cyan/30 bg-black/30 p-4 text-sm">
      <label className="block text-slate-400">
        To
        <input
          className={`${field} mt-1`}
          value={to}
          onChange={(e) => setTo(e.target.value)}
          type="email"
          aria-label="To"
        />
      </label>
      <label className="block text-slate-400">
        Subject
        <input
          className={`${field} mt-1`}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          aria-label="Subject"
        />
      </label>
      <label className="block text-slate-400">
        Body
        <textarea
          className={`${field} mt-1 min-h-48 font-sans leading-relaxed`}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          aria-label="Body"
        />
      </label>
      {error && <div className="text-bad">{error}</div>}
      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          disabled={!valid || busy}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save changes"}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            emailDrafts.delete(action.id);
            setEditing(false);
          }}
        >
          Cancel
        </Button>
        <span className="text-xs text-slate-500">
          Nothing is sent until you hold to approve the edited email.
        </span>
      </div>
    </div>
  );
}

const SEND_HINT =
  "Gmail would not let AgentOS send. Stop the backend, run: python -m agentos google-auth --allow-send --save, start it again, and approve once more.";

function ActionCard({
  action,
  onDone,
}: {
  action: ActionApproval;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState(() => emailDrafts.has(action.id));
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9, filter: "blur(10px)" }}
    >
      <Glow color={action.provider_mode === "live" ? "#f43f5e" : "#ffb020"}>
        <div className="glass space-y-4 rounded-2xl p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-md bg-violet/20 px-2 py-0.5 font-mono text-xs text-violet-200">
              {action.tool_id}
            </span>
            <span
              className="rounded-md px-2 py-0.5 font-mono text-xs font-bold"
              style={
                action.provider_mode === "live"
                  ? { background: "#f43f5e", color: "white" }
                  : { background: "#ffffff14", color: "#cbd5e1" }
              }
            >
              {action.provider_mode === "live"
                ? "LIVE: real effect"
                : `${action.provider_mode}: simulated`}
            </span>
            <Mono>
              {action.agent_id} · {timeAgo(action.created_at)}
            </Mono>
            <button
              type="button"
              onClick={() => go("missions", action.mission_id)}
              className="ml-auto text-xs text-cyan hover:underline"
            >
              Open mission →
            </button>
          </div>
          <div className="text-lg text-slate-100">{action.summary}</div>
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">
              {action.tool_id === "gmail_send"
                ? "The exact email that will be sent"
                : "Exact inputs that will be sent"}
            </div>
            {action.tool_id === "gmail_send" ? (
              <EmailPreview
                action={action}
                editing={editing}
                setEditing={setEditing}
                onSaved={onDone}
              />
            ) : (
              <JsonView value={action.inputs} />
            )}
          </div>
          {!editing && (
            <>
              <Digest value={action.payload_digest} />
              <Decision
                label={
                  action.provider_mode === "live"
                    ? "execute for real"
                    : "approve"
                }
                onApprove={async () => {
                  // A calendar batch that runs for real opens Google Calendar on its first day.
                  const calendar = prepareActionTab(action);
                  let done: ActionApproval;
                  try {
                    done = await api.decideAction(action, "approve");
                  } catch (e) {
                    calendar.failed();
                    throw e;
                  }
                  onDone();
                  const said = calendar.done(done);
                  const source = (
                    done.result?.provenance as { source?: string } | undefined
                  )?.source;
                  if (done.status === "FAILED") {
                    const why = done.error ?? "The tool reported a failure";
                    throw new Error(
                      action.tool_id === "gmail_send" &&
                        /credential|auth|scope|permission/i.test(why)
                        ? SEND_HINT
                        : why,
                    );
                  }
                  if (action.tool_id === "gmail_send" && source === "live")
                    return `Email sent to ${String(action.inputs.to)}`;
                  return (
                    said ??
                    `${action.tool_id} executed${source === "fixture" ? " (offline: simulated, nothing real was sent)" : source === "live" ? " for real" : ""}`
                  );
                }}
                onDeny={async () => {
                  await api.decideAction(action, "deny");
                  onDone();
                  return "Action denied: it will not run";
                }}
              />
            </>
          )}
        </div>
      </Glow>
    </motion.div>
  );
}

export default function Approvals() {
  const deck = useDeck();
  const waiting = useApi(
    () => api.missions("&status=WAITING_APPROVAL"),
    [],
    8000,
  );
  const actions = useApi(() => api.actions("PENDING"), [], 8000);
  const history = useApi(() => api.actions("EXECUTED"), [], 15000);
  const done = () => {
    void waiting.reload();
    void actions.reload();
    void history.reload();
    deck.refresh();
  };
  const count = (waiting.data?.length ?? 0) + (actions.data?.length ?? 0);
  return (
    <div>
      <ScreenTitle kicker="Human in the loop" title="Approvals">
        <div className="font-mono text-sm text-amber">{count} waiting</div>
      </ScreenTitle>
      <ErrorBox error={waiting.error ?? actions.error} />
      <div className="grid gap-10">
        <section>
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-slate-300">
            External actions
          </h2>
          <div className="space-y-5">
            <AnimatePresence>
              {actions.data?.map((a) => (
                <ActionCard key={a.id} action={a} onDone={done} />
              ))}
            </AnimatePresence>
            {actions.data?.length === 0 && (
              <Empty>
                No actions waiting. Emails, calendar events, purchases and
                devices stop here first.
              </Empty>
            )}
          </div>
        </section>
        <section>
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-slate-300">
            Mission results
          </h2>
          <div className="space-y-5">
            <AnimatePresence>
              {waiting.data?.map((m) => (
                <ResultReview key={m.id} mission={m} onDone={done} />
              ))}
            </AnimatePresence>
            {waiting.data?.length === 0 && (
              <Empty>No mission results to review.</Empty>
            )}
          </div>
        </section>
        {history.data && history.data.length > 0 && (
          <Panel title="Recently executed">
            <ul className="divide-y divide-white/5">
              {history.data.slice(0, 10).map((a) => {
                const provenance = (a.result?.provenance ?? null) as {
                  source?: string;
                } | null;
                return (
                  <li
                    key={a.id}
                    className="flex flex-wrap items-center gap-3 py-2 text-sm"
                  >
                    <StatusPill status={a.status} />
                    <span className="min-w-0 flex-1 truncate text-slate-300">
                      {a.summary}
                    </span>
                    <Mono>
                      {provenance?.source === "fixture"
                        ? "offline sample"
                        : (provenance?.source ?? a.provider_mode)}
                    </Mono>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  );
}

/** Where approving this result takes you (filled in, never submitted for you). */
function OpensOn({ mission }: { mission: Mission }) {
  if (
    actsAfterApproval(mission) &&
    (shownPlan(mission.id)?.followups.length ?? 0) > 0
  )
    return null; // the card lists what the agent will do instead
  if (isStudyPlan(mission))
    return (
      <p className="text-xs text-slate-400">
        Approving stages{" "}
        <span className="font-semibold text-cyan">
          Add the study sessions to your Google Calendar
        </span>{" "}
        for one more approval; once that runs, Calendar opens on your first
        study day with the sessions on it.
      </p>
    );
  if (fillsCart(mission))
    return (
      <p className="text-xs text-slate-400">
        Approving fills your{" "}
        <span className="font-semibold text-cyan">store carts</span> with the
        list above (each item in the store that suits it), in AgentOS's own
        browser window. Nothing is ordered or paid until you check out there.
      </p>
    );
  const site =
    mission.planning?.contract === "food_v1"
      ? { label: "your chosen store", copy: undefined }
      : siteFor(mission);
  if (!site) return null;
  return (
    <p className="text-xs text-slate-400">
      Approving opens{" "}
      <span className="font-semibold text-cyan">{site.label}</span> with the
      details filled in
      {site.copy ? " (the text is copied to your clipboard to paste)" : ""}.
      Nothing is booked, bought, sent or posted until you do it there.
    </p>
  );
}
