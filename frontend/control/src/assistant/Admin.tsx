// Assistant admin (operators): usage, unanswered questions, FAQ editor, documents, index,
// conversations. Provider settings are shown read-only: keys stay in .env on the server.
import { FileUp, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useFeedback } from "@/lib/feedback";
import { useApi } from "@/lib/hooks";
import { Button, Empty, ErrorBox, Field, inputClass, Mono, Panel, timeAgo } from "@/ui";
import { assistantApi, type AdminFaq } from "./client";
import { statusLine } from "./Panel";

const MAX_UPLOAD = 5 * 1024 * 1024;

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/10">
      <div className="text-[10px] uppercase tracking-widest text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-bold text-slate-100">{value}</div>
      {hint && <div className="text-[11px] text-slate-500">{hint}</div>}
    </div>
  );
}

function Usage() {
  const stats = useApi(() => assistantApi.analytics(), [], 15000);
  const s = stats.data;
  if (!s) return <ErrorBox error={stats.error} />;
  const peak = Math.max(1, ...s.per_day.map((d) => d.questions));
  const modes = Object.entries(s.answer_modes);
  return (
    <Panel title={`Usage · last ${s.days} days`}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Questions" value={s.questions} />
        <Stat label="Conversations" value={s.conversations} />
        <Stat label="Model calls" value={s.model_calls} hint="answers the AI wrote" />
        <Stat label="Median reply" value={`${(s.median_latency_ms / 1000).toFixed(1)} s`} />
        <Stat label="Helpful" value={s.helpful_rate === null ? "–" : `${Math.round(s.helpful_rate * 100)}%`} hint="of rated answers" />
      </div>
      {s.per_day.length > 0 && (
        <div className="mt-4 flex h-20 items-end gap-1" role="img" aria-label="Questions per day">
          {s.per_day.map((d) => (
            <div key={d.day} className="flex-1 rounded-t bg-cyan/50" style={{ height: `${(d.questions / peak) * 100}%` }} title={`${d.day}: ${d.questions}`} />
          ))}
        </div>
      )}
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <h4 className="mb-2 text-xs uppercase tracking-widest text-slate-500">Most asked</h4>
          {s.top_questions.length ? (
            <ol className="space-y-1 text-sm text-slate-300">
              {s.top_questions.map((q) => (
                <li key={q.question} className="flex gap-2">
                  <Mono>{q.count}×</Mono> <span className="truncate">{q.question}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-slate-500">No questions yet.</p>
          )}
        </div>
        <div>
          <h4 className="mb-2 text-xs uppercase tracking-widest text-slate-500">How answers were made</h4>
          {modes.length ? (
            <ul className="space-y-1 text-sm text-slate-300">
              {modes.map(([mode, n]) => (
                <li key={mode}>
                  <Mono>{n}</Mono> {mode}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No answers yet.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}

function FaqEditor({ prefill }: { prefill: string }) {
  const notify = useFeedback();
  const faqs = useApi(() => assistantApi.faqs(), []);
  const [draft, setDraft] = useState<Partial<AdminFaq>>({ category: "General", question: prefill, answer: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (prefill) setDraft({ category: "General", question: prefill, answer: "" });
  }, [prefill]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await assistantApi.saveFaq({ id: draft.id, category: draft.category || "General", question: draft.question ?? "", answer: draft.answer ?? "" });
      notify({ kind: "ok", title: draft.id ? "FAQ updated" : "FAQ added", body: "The assistant can answer it now." });
      setDraft({ category: "General", question: "", answer: "" });
      await faqs.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Your FAQs" actions={<span className="text-xs text-slate-500">Added to the built-in FAQ and searchable at once</span>}>
      <div className="grid gap-3 md:grid-cols-[10rem_1fr]">
        <Field label="Category">
          <input className={inputClass} value={draft.category ?? ""} maxLength={60} onChange={(e) => setDraft({ ...draft, category: e.target.value })} />
        </Field>
        <Field label="Question">
          <input className={inputClass} value={draft.question ?? ""} maxLength={300} placeholder="How do I…?" onChange={(e) => setDraft({ ...draft, question: e.target.value })} />
        </Field>
        <Field label="Answer" className="md:col-span-2">
          <textarea className={`${inputClass} min-h-24`} value={draft.answer ?? ""} maxLength={4000} onChange={(e) => setDraft({ ...draft, answer: e.target.value })} />
        </Field>
      </div>
      <ErrorBox error={error} className="mt-2" />
      <div className="mt-3 flex gap-2">
        <Button variant="primary" disabled={busy || (draft.question ?? "").trim().length < 5 || (draft.answer ?? "").trim().length < 5} onClick={() => void save()}>
          {draft.id ? "Save changes" : "Add FAQ"}
        </Button>
        {draft.id && <Button onClick={() => setDraft({ category: "General", question: "", answer: "" })}>Cancel</Button>}
      </div>
      <ul className="mt-4 divide-y divide-white/5">
        {(faqs.data ?? []).map((f) => (
          <li key={f.id} className="flex items-start gap-3 py-2 text-sm">
            <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">{f.category}</span>
            <button type="button" className="min-w-0 flex-1 text-left text-slate-200 hover:text-cyan" onClick={() => setDraft(f)}>
              {f.question}
            </button>
            <button
              type="button"
              aria-label={`Delete ${f.question}`}
              className="text-slate-500 hover:text-bad"
              onClick={async () => {
                await assistantApi.deleteFaq(f.id);
                await faqs.reload();
              }}
            >
              <Trash2 size={14} />
            </button>
          </li>
        ))}
        {faqs.data?.length === 0 && <li className="py-2 text-sm text-slate-500">None yet. The built-in FAQs are always included.</li>}
      </ul>
    </Panel>
  );
}

function Knowledge() {
  const notify = useFeedback();
  const docs = useApi(() => assistantApi.documents(), []);
  const status = useApi(() => assistantApi.status(), [], 5000);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = async (f: File) => {
    setError(null);
    if (!/\.(md|markdown|txt)$/i.test(f.name)) return setError("Upload Markdown (.md) or text (.txt) files.");
    if (f.size > MAX_UPLOAD) return setError("Files must be 5 MB or smaller.");
    setBusy(true);
    try {
      await assistantApi.addDocument(f.name, await f.text());
      notify({ kind: "ok", title: `${f.name} added`, body: "It is in the knowledge index now." });
      await docs.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  const index = status.data?.index;
  return (
    <Panel title="Knowledge">
      {index && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Passages" value={index.chunks} hint={Object.entries(index.by_kind).map(([k, n]) => `${n} ${k}`).join(" · ")} />
          <Stat label="Search" value={index.semantic ? "Hybrid" : "Keyword"} hint={index.semantic ? `BM25 + ${index.embedding_model}` : index.embedding_model ? "semantic loading…" : "no embedding model"} />
          <Stat label="AI answers" value={status.data?.model.ready ? "On" : "Off"} hint={status.data ? statusLine(status.data).text : ""} />
          <Stat label="Mode" value={status.data?.mode === "demo" ? "Demo" : "Live"} />
        </div>
      )}
      {index?.error && <p className="mb-3 text-xs text-amber">{index.error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <input ref={file} type="file" accept=".md,.markdown,.txt,text/plain,text/markdown" className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
        <Button onClick={() => file.current?.click()} disabled={busy}>
          <FileUp size={14} className="mr-1 inline" /> Upload document
        </Button>
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await assistantApi.rebuild();
              notify({ kind: "ok", title: "Index rebuilt", body: "Docs, FAQs and documents were re-read." });
              await status.reload();
            } finally {
              setBusy(false);
            }
          }}
        >
          <RefreshCw size={14} className="mr-1 inline" /> Rebuild index
        </Button>
        <span className="text-xs text-slate-500">Markdown or text, up to 5 MB. The project's docs and README are always included.</span>
      </div>
      <ErrorBox error={error} className="mt-2" />
      <ul className="mt-3 divide-y divide-white/5 text-sm">
        {(docs.data ?? []).map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-2">
            <span className="min-w-0 flex-1 truncate text-slate-200">{d.name}</span>
            <Mono>{(d.size / 1024).toFixed(1)} KB</Mono>
            <span className="text-xs text-slate-500">{timeAgo(d.created_at)}</span>
            <button
              type="button"
              aria-label={`Delete ${d.name}`}
              className="text-slate-500 hover:text-bad"
              onClick={async () => {
                await assistantApi.deleteDocument(d.id);
                await docs.reload();
              }}
            >
              <Trash2 size={14} />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-slate-500">
        The AI provider and keys are set in <Mono>.env</Mono> on the server and never sent to the browser; the assistant's own model budget comes from <Mono>agentos assistant-model</Mono>.
      </p>
    </Panel>
  );
}

function Unanswered({ onTurnIntoFaq }: { onTurnIntoFaq: (q: string) => void }) {
  const list = useApi(() => assistantApi.unanswered(), [], 15000);
  return (
    <Panel title="Unanswered questions">
      {!list.data?.length ? (
        <Empty>Nothing unanswered. Questions the docs can't answer land here.</Empty>
      ) : (
        <ul className="divide-y divide-white/5 text-sm">
          {list.data.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1 text-slate-200">{u.question}</span>
              <span className="text-xs text-slate-500">{timeAgo(u.created_at)}</span>
              <button type="button" className="text-xs font-semibold text-cyan hover:underline" onClick={() => onTurnIntoFaq(u.question)}>
                Answer as FAQ
              </button>
              <button
                type="button"
                className="text-xs text-slate-400 hover:text-white"
                onClick={async () => {
                  await assistantApi.resolve(u.id);
                  await list.reload();
                }}
              >
                Dismiss
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Conversations() {
  const list = useApi(() => assistantApi.conversations(), [], 15000);
  const [open, setOpen] = useState<string | null>(null);
  const thread = useApi(async () => (open ? assistantApi.conversation(open) : []), [open]);
  return (
    <Panel title="Conversations">
      {!list.data?.length ? (
        <Empty>No conversations yet.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <ul className="max-h-80 divide-y divide-white/5 overflow-y-auto text-sm">
            {list.data.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setOpen(c.id)} className={`w-full py-2 text-left ${open === c.id ? "text-cyan" : "text-slate-300 hover:text-white"}`}>
                  <span className="block truncate">{c.title}</span>
                  <span className="text-[11px] text-slate-500">
                    {c.messages} messages · {timeAgo(c.updated_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {(thread.data ?? []).map((m) => (
              <div key={m.id} className={`rounded-lg px-3 py-2 text-xs ${m.role === "user" ? "bg-cyan/10 text-slate-100" : "bg-white/[0.04] text-slate-300"}`}>
                {m.role === "assistant" && <Mono>{m.mode}</Mono>} {m.text}
              </div>
            ))}
            {!open && <p className="text-sm text-slate-500">Pick a conversation to read it.</p>}
          </div>
        </div>
      )}
    </Panel>
  );
}

export default function AssistantAdmin() {
  const [prefill, setPrefill] = useState("");
  return (
    <div className="space-y-5">
      <Usage />
      <Unanswered
        onTurnIntoFaq={(q) => {
          setPrefill(q);
          document.getElementById("faq-editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />
      <div id="faq-editor">
        <FaqEditor prefill={prefill} />
      </div>
      <Knowledge />
      <Conversations />
    </div>
  );
}
