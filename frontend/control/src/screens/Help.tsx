// Help: frequently asked questions, searchable. #/help/<id> opens one question directly.
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAssistant } from "@/assistant/store";
import { FAQ, type Faq } from "@/help/faq";
import { SleeveArt } from "@/help/SleeveArt";
import "@/help/crate.css";
import { go } from "@/lib/router";
import { Empty, Panel, ScreenTitle } from "@/ui";

/** `backticks` in an answer become code; everything else is plain text. */
function Rich({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code
        key={i}
        className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[0.85em] text-cyan"
      >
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
  const tab =
    questionId === "ask" || questionId === "admin" ? questionId : "faq";
  const canAdmin = status?.can_admin ?? true;
  return (
    <div>
      <ScreenTitle
        kicker={
          tab === "faq"
            ? "Help · FAQ"
            : tab === "ask"
              ? "Help · Assistant"
              : "Help · Admin"
        }
        title={
          tab === "faq"
            ? "Questions & answers"
            : tab === "ask"
              ? "Ask AgentOS"
              : "Assistant admin"
        }
      />
      <div
        className="mb-6 flex gap-2"
        role="tablist"
        aria-label="Help sections"
      >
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
      <Suspense
        fallback={
          <div className="py-16 text-center font-mono text-sm text-slate-500">
            Loading…
          </div>
        }
      >
        {tab === "ask" ? (
          <AskView />
        ) : tab === "admin" ? (
          canAdmin ? (
            <AssistantAdmin />
          ) : (
            <Empty>The assistant admin needs the operator role.</Empty>
          )
        ) : (
          <FaqList questionId={questionId} />
        )}
      </Suspense>
    </div>
  );
}

const total = FAQ.reduce((n, g) => n + g.items.length, 0);
const ALL_ITEMS = FAQ.flatMap((g) =>
  g.items.map((item) => ({ item, group: g })),
);
const SHORT: Record<string, string> = {
  "Getting started": "Start",
  "Approvals and safety": "Safety",
  "Sites and hand-offs": "Sites",
  "Food and groceries": "Food",
  "Study plans and Google Calendar": "Calendar",
  "AI models and allowances": "Models",
};
const shortTitle = (title: string) => SHORT[title] ?? title;

function FaqList({ questionId }: { questionId: string | null }) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(() =>
    ALL_ITEMS.some((e) => e.item.id === questionId) ? questionId : null,
  );
  const shelf = useRef<HTMLDivElement>(null);
  const shown = useMemo(
    () =>
      FAQ.filter((g) => !group || g.id === group)
        .map((g) => ({
          ...g,
          items: g.items.filter((item) => matches(item, query)),
        }))
        .filter((g) => g.items.length),
    [query, group],
  );
  const count = shown.reduce((n, g) => n + g.items.length, 0);
  const onShelf = ALL_ITEMS.filter((e) =>
    shown.some((g) => g.id === e.group.id && g.items.includes(e.item)),
  );
  const current = onShelf.find((e) => e.item.id === picked) ?? null;

  // A deep link (#/help/hold) picks its sleeve and scrolls to its question; it renders open.
  useEffect(() => {
    if (!questionId) return;
    if (ALL_ITEMS.some((e) => e.item.id === questionId)) setPicked(questionId);
    document
      .getElementById(`faq-${questionId}`)
      ?.scrollIntoView({ block: "center" });
  }, [questionId]);

  // The shelf leans toward the pointer unless the system asks for reduced motion.
  const lean = (event: React.PointerEvent<HTMLDivElement>) => {
    if (
      event.pointerType === "touch" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const box = event.currentTarget.getBoundingClientRect();
    shelf.current?.style.setProperty(
      "--tilt",
      (((event.clientX - box.left) / box.width) * 2 - 1).toFixed(3),
    );
  };

  const pickNear = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const buttons = [
      ...(shelf.current?.querySelectorAll<HTMLButtonElement>(".crate-sleeve") ??
        []),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    buttons[
      (at + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) %
        buttons.length
    ].focus();
  };

  return (
    <div>
      <section className="crate mb-8" aria-label="Questions as a record crate">
        <div className="crate-tabs">
          <label className="crate-search">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
              <circle
                cx="7"
                cy="7"
                r="4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <path
                d="m10.5 10.5 3 3"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
            <input
              type="search"
              placeholder="Search, e.g. calendar"
              aria-label="Search the FAQ"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="contents" role="group" aria-label="Topics">
            {[
              { id: null, title: "All", items: ALL_ITEMS.map((e) => e.item) },
              ...FAQ,
            ].map((g) => (
              <button
                key={g.id ?? "all"}
                type="button"
                className="crate-tab"
                aria-pressed={group === g.id}
                title={g.title}
                onClick={() => setGroup(g.id)}
              >
                {g.id ? shortTitle(g.title) : "All"}
                <sup>
                  {g.items.filter((item) => matches(item, query)).length}
                </sup>
              </button>
            ))}
          </div>
        </div>
        {onShelf.length > 0 && (
          <div
            className="crate-scroll"
            onPointerMove={lean}
            onPointerLeave={() =>
              shelf.current?.style.setProperty("--tilt", "0")
            }
          >
            <div className="crate-rack">
              <div
                ref={shelf}
                className={`crate-shelf ${current ? "has-pick" : ""}`}
                onKeyDown={pickNear}
              >
                {onShelf.map(({ item }) => {
                  const index = ALL_ITEMS.findIndex((e) => e.item === item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="crate-sleeve"
                      aria-pressed={item.id === current?.item.id}
                      aria-label={`${String(index + 1).padStart(2, "0")}: ${item.q}`}
                      onClick={() =>
                        setPicked(item.id === current?.item.id ? null : item.id)
                      }
                    >
                      <span className="crate-disc" aria-hidden />
                      <span className="crate-cover" aria-hidden>
                        <SleeveArt index={index} />
                        <span className="crate-no">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="crate-plank" aria-hidden />
            </div>
          </div>
        )}
        <div className="crate-foot">
          <h2 className="crate-title">
            Questions,
            <br />
            answered.
          </h2>
          <div
            className="crate-readout"
            aria-live="polite"
            key={current?.item.id ?? "intro"}
          >
            {current ? (
              <>
                <p className="crate-kicker">
                  Track{" "}
                  {String(
                    ALL_ITEMS.findIndex((e) => e.item === current.item) + 1,
                  ).padStart(2, "0")}{" "}
                  / {current.group.title}
                </p>
                <p className="crate-q">{current.item.q}</p>
                <div className="crate-a">
                  {current.item.a.map((paragraph) => (
                    <p key={paragraph}>
                      <Rich text={paragraph} />
                    </p>
                  ))}
                </div>
                <div className="crate-links">
                  {current.item.open && (
                    <button
                      type="button"
                      onClick={() => go(current.item.open!.screen)}
                    >
                      {current.item.open.label} →
                    </button>
                  )}
                  <button type="button" onClick={() => setPicked(null)}>
                    Put it back
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="crate-kicker">
                  {count} of {total} questions
                </p>
                <div className="crate-a">
                  <p>
                    {count
                      ? "Pull a sleeve off the shelf to read its answer, or browse every answer below."
                      : `No question matches "${query}". Try fewer words.`}
                  </p>
                </div>
                <div className="crate-links">
                  <button type="button" onClick={() => go("help", "ask")}>
                    Can't find it? Ask the assistant →
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </section>
      {!count ? (
        <Empty>No question matches "{query}". Try fewer words.</Empty>
      ) : (
        <div className="space-y-5">
          {shown.map((g) => (
            <Panel key={g.id} title={g.title}>
              <div className="divide-y divide-white/5">
                {g.items.map((item) => (
                  <details
                    key={item.id}
                    id={`faq-${item.id}`}
                    open={item.id === questionId || undefined}
                    className="group py-3"
                  >
                    <summary className="flex cursor-pointer list-none items-start gap-3 text-[15px] font-semibold text-slate-100 marker:hidden">
                      <span
                        className="mt-0.5 text-cyan transition group-open:rotate-90"
                        aria-hidden
                      >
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
                        <button
                          type="button"
                          onClick={() => go(item.open!.screen)}
                          className="text-xs font-semibold text-cyan hover:underline"
                        >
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
