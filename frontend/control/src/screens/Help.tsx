// Help: frequently asked questions, searchable. #/help/<id> opens one question directly.
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAssistant } from "@/assistant/store";
import { FAQ, type Faq } from "@/help/faq";
import { go } from "@/lib/router";
import { Empty, inputClass, Panel, ScreenTitle } from "@/ui";

/** `backticks` in an answer become code; everything else is plain text. */
function Rich({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={i} className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[0.85em] text-cyan">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
const matches = (item: Faq, query: string) => {
  const haystack = `${item.q} ${item.a.join(" ")}`.toLowerCase();
  return words(query).every((w) => haystack.includes(w));
};

const AskView = lazy(() => import("@/assistant/AskView"));
const AssistantAdmin = lazy(() => import("@/assistant/Admin"));

const TABS = [
  { id: "faq", label: "FAQ" },
  { id: "ask", label: "Ask AgentOS" },
  { id: "admin", label: "Admin" },
] as const;

/** Help: the FAQ, the full assistant view (#/help/ask) and its admin (#/help/admin). */
export default function Help({ questionId }: { questionId: string | null }) {
  const { status } = useAssistant();
  const tab = questionId === "ask" || questionId === "admin" ? questionId : "faq";
  const canAdmin = status?.can_admin ?? true;
  return (
    <div>
      <ScreenTitle kicker={tab === "faq" ? "Help · FAQ" : tab === "ask" ? "Help · Assistant" : "Help · Admin"} title={tab === "faq" ? "Questions & answers" : tab === "ask" ? "Ask AgentOS" : "Assistant admin"} />
      <div className="mb-6 flex gap-2" role="tablist" aria-label="Help sections">
        {TABS.filter((t) => t.id !== "admin" || canAdmin).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => go("help", t.id === "faq" ? null : t.id)}
            className={`rounded-full px-4 py-1.5 text-sm ring-1 transition ${tab === t.id ? "bg-cyan/15 text-cyan ring-cyan/60" : "text-slate-300 ring-white/15 hover:ring-white/40"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <Suspense fallback={<div className="py-16 text-center font-mono text-sm text-slate-500">Loading…</div>}>
        {tab === "ask" ? <AskView /> : tab === "admin" ? canAdmin ? <AssistantAdmin /> : <Empty>The assistant admin needs the operator role.</Empty> : <FaqList questionId={questionId} />}
      </Suspense>
    </div>
  );
}

function FaqList({ questionId }: { questionId: string | null }) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      FAQ.filter((g) => !group || g.id === group)
        .map((g) => ({ ...g, items: g.items.filter((item) => matches(item, query)) }))
        .filter((g) => g.items.length),
    [query, group],
  );
  const count = shown.reduce((n, g) => n + g.items.length, 0);

  // A deep link (#/help/hold) scrolls to its question; it renders open.
  useEffect(() => {
    if (questionId) document.getElementById(`faq-${questionId}`)?.scrollIntoView({ block: "center" });
  }, [questionId]);

  return (
    <div>
      <div className="mb-6 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-xs text-slate-500">{count} of {FAQ.reduce((n, g) => n + g.items.length, 0)} questions</span>
          <button type="button" onClick={() => go("help", "ask")} className="ml-auto text-xs font-semibold text-cyan hover:underline">
            Can't find it? Ask the assistant →
          </button>
        </div>
        <input
          type="search"
          className={inputClass}
          placeholder="Search the FAQ, e.g. calendar, approve, cart, allowance"
          aria-label="Search the FAQ"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="flex flex-wrap gap-2" role="group" aria-label="Topics">
          {[{ id: null, title: "All topics" }, ...FAQ].map((g) => (
            <button
              key={g.id ?? "all"}
              type="button"
              aria-pressed={group === g.id}
              onClick={() => setGroup(g.id)}
              className={`rounded-full px-3 py-1 text-xs ring-1 transition ${group === g.id ? "bg-cyan/15 text-cyan ring-cyan/60" : "text-slate-300 ring-white/15 hover:ring-white/40"}`}
            >
              {g.title}
            </button>
          ))}
        </div>
      </div>
      {!count ? (
        <Empty>No question matches "{query}". Try fewer words.</Empty>
      ) : (
        <div className="space-y-5">
          {shown.map((g) => (
            <Panel key={g.id} title={g.title}>
              <div className="divide-y divide-white/5">
                {g.items.map((item) => (
                  <details key={item.id} id={`faq-${item.id}`} open={item.id === questionId || undefined} className="group py-3">
                    <summary className="flex cursor-pointer list-none items-start gap-3 text-[15px] font-semibold text-slate-100 marker:hidden">
                      <span className="mt-0.5 text-cyan transition group-open:rotate-90" aria-hidden>
                        ›
                      </span>
                      {item.q}
                    </summary>
                    <div className="mt-2 space-y-2 pl-6 text-sm leading-relaxed text-slate-300">
                      {item.a.map((paragraph) => (
                        <p key={paragraph}>
                          <Rich text={paragraph} />
                        </p>
                      ))}
                      {item.open && (
                        <button type="button" onClick={() => go(item.open!.screen)} className="text-xs font-semibold text-cyan hover:underline">
                          {item.open.label} →
                        </button>
                      )}
                    </div>
                  </details>
                ))}
              </div>
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}
