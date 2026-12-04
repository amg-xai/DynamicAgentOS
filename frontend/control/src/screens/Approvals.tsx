// The approvals inbox. Approve is always press-and-hold, the exact digest is visible and sent
// back, and nothing is ever approved automatically.
import { useState, type CSSProperties } from "react";
import {
  isStudyPlan,
  prepareActionTab,
  prepareApprovalTab,
  siteFor,
} from "@/lib/approvalSites";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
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
import NightGarden from "@/components/NightGarden";
import "@/components/highframe.css";
import { useDeck } from "@/lib/deck";
import { useFeedback } from "@/lib/feedback";
import { useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { lookOf } from "@/roles";
import { ErrorBox, HoldButton, JsonView, StatusPill, timeAgo } from "@/ui";

// A 409 says why (for example, already decided elsewhere); the list refreshes itself after it.
const conflictText = (e: unknown) =>
  e instanceof ApiError && e.status === 409
    ? `${e.message.replace(/\.$/, "")}. The list has been refreshed.`
    : e instanceof Error
      ? e.message
      : String(e);

function Digest({ value }: { value: string }) {
  return (
    <div className="hf-digest">
      <div className="hf-label !mb-0">You are approving digest</div>
      <div>{value}</div>
    </div>
  );
}

function Decision({
  onApprove,
  onDeny,
  label,
  live = false,
}: {
  onApprove: () => Promise<string>;
  onDeny: () => Promise<string>;
  label: string;
  live?: boolean;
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
        <HoldButton
          disabled={busy}
          onConfirm={() => void act(onApprove)}
          className={live ? "hf-hold hf-hold-live" : "hf-hold"}
        >
          Hold to {label}
        </HoldButton>
        <button
          type="button"
          className="hf-pill hf-pill-line"
          disabled={busy}
          onClick={() => void act(onDeny)}
        >
          Deny
        </button>
        <span className="hf-meta">Hold for 1.5 s (mouse, Space or Enter)</span>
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
          <article className="hf-card">
            <div className="hf-card-head">
              <span
                className="hf-tag"
                style={{ "--dot": look.color } as CSSProperties}
              >
                <i />
                {mission.role_id}
              </span>
              <span className="hf-tag">Result review</span>
              <span className="hf-meta">
                task {a.task_id} · {timeAgo(a.created_at)}
              </span>
              <button
                type="button"
                onClick={() => go("missions", mission.id)}
                className="hf-link"
              >
                Open mission →
              </button>
            </div>
            <h3 className="hf-card-title hf-serif">{mission.goal}</h3>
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
            <details className="hf-details">
              <summary>Exact reviewed outputs</summary>
              <JsonView value={a.payload.outputs} className="mt-2" />
            </details>
            <CartEditor mission={mission} />
            <Followups mission={mission} />
            <Digest value={a.payload_digest} />
            <OpensOn mission={mission} />
            {isOutdated(a) && (
              <div className="hf-notice">
                <span>
                  This result was made by an older version of AgentOS, so it
                  can't be approved. One click plans it again with the same
                  goal.
                </span>
                <button
                  type="button"
                  className="hf-pill hf-pill-cream hf-pill-sm"
                  onClick={() => void planAgain(a)}
                >
                  Plan it again
                </button>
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
          </article>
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
  const field = "hf-field";
  const valid =
    /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(to.trim()) &&
    subject.trim() !== "" &&
    body.trim() !== "";
  if (!editing) {
    return (
      <div className="hf-mail">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 break-words">
            <div>
              <span className="hf-mail-k">To </span>
              {text("to")}
            </div>
            <div className="mt-1">
              <span className="hf-mail-k">Subject </span>
              <span className="hf-serif text-[1.05rem]">{text("subject")}</span>
            </div>
          </div>
          <button
            type="button"
            className="hf-pill hf-pill-line hf-pill-sm"
            onClick={() => setEditing(true)}
            aria-label="Edit this email before sending"
          >
            Edit
          </button>
        </div>
        <pre>{text("body")}</pre>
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
    <div className="hf-mail space-y-3">
      <label className="hf-mail-k block">
        To
        <input
          className={field}
          value={to}
          onChange={(e) => setTo(e.target.value)}
          type="email"
          aria-label="To"
        />
      </label>
      <label className="hf-mail-k block">
        Subject
        <input
          className={field}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          aria-label="Subject"
        />
      </label>
      <label className="hf-mail-k block">
        Body
        <textarea
          className={field}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          aria-label="Body"
        />
      </label>
      {error && <div className="text-rose-300">{error}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="hf-pill hf-pill-cream"
          disabled={!valid || busy}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save changes"}
        </button>
        <button
          type="button"
          className="hf-pill hf-pill-line"
          disabled={busy}
          onClick={() => {
            emailDrafts.delete(action.id);
            setEditing(false);
          }}
        >
          Cancel
        </button>
        <span className="hf-meta">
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
  const live = action.provider_mode === "live";
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9, filter: "blur(10px)" }}
    >
      <article className="hf-card" data-live={live || undefined}>
        <div className="hf-card-head">
          <span
            className="hf-tag"
            style={{ "--dot": "#b48cff" } as CSSProperties}
          >
            <i />
            {action.tool_id}
          </span>
          <span className="hf-tag" data-live={live || undefined}>
            {live ? "LIVE: real effect" : `${action.provider_mode}: simulated`}
          </span>
          <span className="hf-meta">
            {action.agent_id} · {timeAgo(action.created_at)}
          </span>
          <button
            type="button"
            onClick={() => go("missions", action.mission_id)}
            className="hf-link"
          >
            Open mission →
          </button>
        </div>
        <h3 className="hf-card-title hf-serif">{action.summary}</h3>
        <div>
          <div className="hf-label">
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
              live={live}
              label={live ? "execute for real" : "approve"}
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
      </article>
    </motion.div>
  );
}

const HEADLINE = [
  "Nothing",
  "goes",
  "out",
  "until",
  "you",
  "*actually*",
  "say",
  "so",
];

const scrollTo = (id: string) =>
  document
    .getElementById(id)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });

function Mark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <rect x="1" y="1" width="22" height="22" rx="7" fill="#f4ecdc" />
      <path
        d="M7 12.5l3.2 3.2L17 8.8"
        stroke="#1b1814"
        strokeWidth="2.2"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const Caret = () => (
  <svg viewBox="0 0 10 6" aria-hidden>
    <path
      d="M1 1l4 4 4-4"
      stroke="currentColor"
      strokeWidth="1.5"
      fill="none"
    />
  </svg>
);

/** The product window: the approval pipeline, with what is actually waiting in it. */
function PipelineWindow({
  actions,
  missions,
  executed,
}: {
  actions: ActionApproval[];
  missions: Mission[];
  executed: number;
}) {
  const waiting = actions.length + missions.length;
  const queue = [
    ...actions.map((a) => ({ id: a.id, tag: a.tool_id, text: a.summary })),
    ...missions.map((m) => ({ id: m.id, tag: m.role_id, text: m.goal })),
  ].slice(0, 3);
  return (
    <div className="hf-window" aria-hidden>
      <div className="hf-window-bar">
        <i />
        <i />
        <i />
        <span>Approval pipeline</span>
      </div>
      <div className="hf-window-body">
        <div className="hf-side">
          <div className="hf-side-label">Inbox</div>
          <div data-on>
            Waiting <small>{waiting}</small>
          </div>
          <div>
            Actions <small>{actions.length}</small>
          </div>
          <div>
            Results <small>{missions.length}</small>
          </div>
          <div>
            Executed <small>{executed}</small>
          </div>
          <div className="hf-side-label mt-3">Rules</div>
          <div>Hold to approve</div>
          <div>Digest pinned</div>
        </div>
        <div className="hf-flow">
          <h4>Human-in-the-loop orchestrator</h4>
          <p>Every outward step pauses for your hand.</p>
          <div className="hf-nodes">
            <svg
              className="hf-wires"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              <path
                className="hf-wire"
                d="M46 25H54"
                vectorEffect="non-scaling-stroke"
              />
              <path
                className="hf-wire"
                d="M77 46C77 54 23 46 23 54"
                vectorEffect="non-scaling-stroke"
              />
              <path
                className="hf-wire"
                d="M46 75H54"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <div
              className="hf-node"
              style={{ "--dot": "#b48cff" } as CSSProperties}
            >
              <b>
                <i />
                Agent prepares
              </b>
              <span>drafts, carts, bookings</span>
            </div>
            <div
              className="hf-node"
              data-wait={waiting > 0 || undefined}
              style={{ "--dot": "#e0457e" } as CSSProperties}
            >
              <b>
                <i />
                Waiting for you
              </b>
              <span>{waiting === 0 ? "all clear" : `${waiting} on hold`}</span>
            </div>
            <div
              className="hf-node"
              style={{ "--dot": "#e2b53a" } as CSSProperties}
            >
              <b>
                <i />
                Hold 1.5 s
              </b>
              <span>exact digest signed</span>
            </div>
            <div
              className="hf-node"
              style={{ "--dot": "#3aa877" } as CSSProperties}
            >
              <b>
                <i />
                Runs
              </b>
              <span>{executed} carried out</span>
            </div>
          </div>
          <div className="hf-queue">
            {queue.length === 0 ? (
              <div>
                <span>Nothing in the queue. New requests land here first.</span>
              </div>
            ) : (
              queue.map((q) => (
                <div key={q.id}>
                  <b className="font-mono text-[0.62rem]">{q.tag}</b>
                  <span>{q.text}</span>
                  <em>waiting</em>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionHead({
  id,
  kicker,
  title,
  italic,
  note,
}: {
  id: string;
  kicker: string;
  title: string;
  italic: string;
  note: string;
}) {
  return (
    <div className="hf-section-head" id={id}>
      <div>
        <div className="hf-kicker">{kicker}</div>
        <h2 className="hf-h2 hf-serif">
          {title} <em>{italic}</em>
        </h2>
      </div>
      <p>{note}</p>
    </div>
  );
}

function Quiet({ title, children }: { title: string; children: string }) {
  return (
    <div className="hf-empty">
      <div className="hf-serif">{title}</div>
      <p>{children}</p>
    </div>
  );
}

export default function Approvals() {
  const deck = useDeck();
  const { lite } = usePerf();
  const reduce = useReducedMotion();
  const still = lite || !!reduce;
  const [how, setHow] = useState(false);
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
  const executed = history.data ?? [];
  const pendingNames = [
    ...(actions.data ?? []).map((a) => ({
      id: a.id,
      text: a.summary,
      to: "hf-actions",
    })),
    ...(waiting.data ?? []).map((m) => ({
      id: m.id,
      text: m.goal,
      to: "hf-results",
    })),
  ];
  return (
    <div className="hf-screen theme-dark" data-still={still || undefined}>
      <NightGarden className="hf-sky" still={still} />
      <div className="hf-sky-fade" />

      <header className="hf-top">
        <div className="hf-brand">
          <Mark />
          AgentOS
        </div>
        <ul className="hf-nav">
          <li>
            <button type="button" onClick={() => scrollTo("hf-actions")}>
              Actions <Caret />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => scrollTo("hf-results")}>
              Results <Caret />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => scrollTo("hf-history")}>
              History
            </button>
          </li>
          <li>
            <button type="button" onClick={() => setHow((v) => !v)}>
              How it works
            </button>
          </li>
        </ul>
        <div className="hf-top-end">
          <button
            type="button"
            className="hf-pill hf-pill-line hf-pill-sm"
            onClick={() => scrollTo(count ? "hf-actions" : "hf-history")}
          >
            {count} waiting
          </button>
        </div>
      </header>

      <section className="hf-hero">
        <div>
          <h1
            className="hf-h1 hf-serif"
            aria-label="Nothing goes out until you actually say so"
          >
            {HEADLINE.map((w, i) => {
              const italic = w.startsWith("*");
              const word = italic ? w.slice(1, -1) : w;
              return (
                <motion.span
                  key={w}
                  className="hf-word"
                  aria-hidden
                  initial={
                    still ? false : { opacity: 0, y: 18, filter: "blur(8px)" }
                  }
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                  transition={{
                    delay: 0.15 + i * 0.07,
                    duration: 0.6,
                    ease: "easeOut",
                  }}
                >
                  {italic ? <em>{word}</em> : word}
                  {i < HEADLINE.length - 1 ? " " : ""}
                </motion.span>
              );
            })}
          </h1>
          <motion.p
            className="hf-sub"
            initial={still ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.8, duration: 0.6 }}
          >
            {count === 0
              ? "Every email, booking and purchase your agents prepare waits here first. Right now the garden is quiet."
              : `${count} ${count === 1 ? "thing is" : "things are"} waiting, exactly as ${count === 1 ? "it" : "they"} will go out. Read it, then hold to approve or deny.`}
          </motion.p>
          <motion.div
            className="hf-ctas"
            initial={still ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.95, duration: 0.6 }}
          >
            <button
              type="button"
              className="hf-pill hf-pill-cream"
              onClick={() =>
                scrollTo(actions.data?.length ? "hf-actions" : "hf-results")
              }
            >
              {count ? `Review ${count} waiting` : "See the inbox"}
            </button>
            <button
              type="button"
              className="hf-pill hf-pill-smoke"
              aria-expanded={how}
              onClick={() => setHow((v) => !v)}
            >
              <span className="hf-play">
                <svg viewBox="0 0 8 10" aria-hidden>
                  <path d="M0 0l8 5-8 5z" fill="currentColor" />
                </svg>
              </span>
              How approvals work
            </button>
          </motion.div>
          <AnimatePresence>
            {how && (
              <motion.ol
                className="hf-steps"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
              >
                <li>
                  <b>i.</b> An agent prepares the email, booking or cart, then
                  stops.
                </li>
                <li>
                  <b>ii.</b> You read exactly what will go out; the digest pins
                  it.
                </li>
                <li>
                  <b>iii.</b> Hold for 1.5 s to approve. Nothing is ever
                  approved for you.
                </li>
              </motion.ol>
            )}
          </AnimatePresence>
        </div>
        <motion.div
          initial={still ? false : { opacity: 0, y: 30, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ delay: 0.5, duration: 0.8, ease: "easeOut" }}
        >
          <PipelineWindow
            actions={actions.data ?? []}
            missions={waiting.data ?? []}
            executed={executed.length}
          />
        </motion.div>
      </section>

      <div className="hf-body">
        <div className="hf-body-sky" aria-hidden>
          <NightGarden
            className="hf-body-canvas"
            seed={41}
            blooms={55}
            stems={110}
            still={still}
          />
        </div>
        <ErrorBox error={waiting.error ?? actions.error} />
        <section>
          <SectionHead
            id="hf-actions"
            kicker="External actions"
            title="Ready to leave,"
            italic="waiting on you"
            note="Emails, calendar events, purchases and devices. Live ones have a real effect the moment you approve."
          />
          <div className="hf-stack">
            <AnimatePresence>
              {actions.data?.map((a) => (
                <ActionCard key={a.id} action={a} onDone={done} />
              ))}
            </AnimatePresence>
            {actions.data?.length === 0 && (
              <Quiet title="No actions waiting">
                Emails, calendar events, purchases and devices stop here first.
              </Quiet>
            )}
          </div>
        </section>
        <section>
          <SectionHead
            id="hf-results"
            kicker="Mission results"
            title="Finished work,"
            italic="for your eyes"
            note="Read what each mission produced. Approving applies it; denying throws it away."
          />
          <div className="hf-stack">
            <AnimatePresence>
              {waiting.data?.map((m) => (
                <ResultReview key={m.id} mission={m} onDone={done} />
              ))}
            </AnimatePresence>
            {waiting.data?.length === 0 && (
              <Quiet title="Nothing to review">
                Mission results that need a decision appear here.
              </Quiet>
            )}
          </div>
        </section>
        <section>
          <SectionHead
            id="hf-history"
            kicker="Recently executed"
            title="Already"
            italic="out in the world"
            note="The last ten actions you approved, and where they ran."
          />
          {executed.length > 0 ? (
            <ul className="hf-history">
              {executed.slice(0, 10).map((a) => {
                const provenance = (a.result?.provenance ?? null) as {
                  source?: string;
                } | null;
                return (
                  <li key={a.id}>
                    <StatusPill status={a.status} />
                    <span>{a.summary}</span>
                    <span className="hf-meta">
                      {provenance?.source === "fixture"
                        ? "offline sample"
                        : (provenance?.source ?? a.provider_mode)}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Quiet title="Nothing has run yet">
              Approved actions are listed here once they have run.
            </Quiet>
          )}
        </section>
      </div>

      <footer className="hf-foot">
        <NightGarden
          className="hf-foot-sky"
          seed={23}
          blooms={40}
          stems={90}
          still={still}
        />
        <div className="hf-foot-band">
          <div className="hf-foot-brand">
            <div className="hf-brand">
              <Mark />
              AgentOS
            </div>
            <p>
              Every email, booking and purchase stops here first. Nothing is
              approved for you, ever.
            </p>
            <button
              type="button"
              className="hf-pill hf-pill-cream hf-pill-sm"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            >
              Back to the top
            </button>
          </div>
          <div>
            <h5>Pending</h5>
            <ul>
              {pendingNames.slice(0, 5).map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => scrollTo(p.to)}>
                    {p.text}
                  </button>
                </li>
              ))}
              {pendingNames.length === 0 && <li data-quiet>All clear</li>}
            </ul>
          </div>
          <div>
            <h5>Executed</h5>
            <ul>
              {executed.slice(0, 5).map((a) => (
                <li key={a.id}>{a.summary}</li>
              ))}
              {executed.length === 0 && <li data-quiet>Nothing yet</li>}
            </ul>
          </div>
          <div>
            <h5>Elsewhere</h5>
            <ul>
              {(
                [
                  ["missions", "Missions"],
                  ["roles", "Roles"],
                  ["autopilot", "Autopilot"],
                  ["integrations", "Integrations"],
                ] as const
              ).map(([to, label]) => (
                <li key={to}>
                  <button type="button" onClick={() => go(to)}>
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </footer>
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
      <p className="hf-note">
        Approving stages{" "}
        <strong>Add the study sessions to your Google Calendar</strong> for one
        more approval; once that runs, Calendar opens on your first study day
        with the sessions on it.
      </p>
    );
  if (fillsCart(mission))
    return (
      <p className="hf-note">
        Approving fills your <strong>store carts</strong> with the list above
        (each item in the store that suits it), in AgentOS's own browser window.
        Nothing is ordered or paid until you check out there.
      </p>
    );
  const site =
    mission.planning?.contract === "food_v1"
      ? { label: "your chosen store", copy: undefined }
      : siteFor(mission);
  if (!site) return null;
  return (
    <p className="hf-note">
      Approving opens <strong>{site.label}</strong> with the details filled in
      {site.copy ? " (the text is copied to your clipboard to paste)" : ""}.
      Nothing is booked, bought, sent or posted until you do it there.
    </p>
  );
}
