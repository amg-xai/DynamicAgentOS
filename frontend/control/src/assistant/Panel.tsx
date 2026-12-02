// The floating assistant: a launcher on every screen and a docked panel with the 3D avatar.
import gsap from "gsap";
import { Expand, MessageCircleQuestion, Plus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { go, useRoute } from "@/lib/router";
import { Avatar, Avatar2D, STATE_LABEL } from "./Avatar";
import { Composer, Thread } from "./Chat";
import type { AssistantStatus } from "./client";
import { useAssistant } from "./store";

/** One honest line about what the assistant can do right now. */
export function statusLine(status: AssistantStatus | null): { text: string; tone: string } {
  if (!status) return { text: "Connecting…", tone: "text-slate-500" };
  const loading = status.index.state === "keyword" && status.index.embedding_model ? " · loading semantic search" : "";
  if (status.mode === "demo") return { text: `Offline demo · answers straight from the docs${loading}`, tone: "text-slate-400" };
  if (status.model.ready) return { text: `AI answers from the docs · ${status.model.left}/${status.model.total} left${loading}`, tone: "text-ok" };
  return { text: `Answers from the docs · ${status.model.reason}${loading}`, tone: "text-amber" };
}

export default function AssistantPanel() {
  const a = useAssistant();
  const route = useRoute();
  const panel = useRef<HTMLDivElement>(null);
  const fullView = route.screen === "help" && route.param === "ask";

  useLayoutEffect(() => {
    if (a.open && panel.current)
      gsap.fromTo(panel.current, { y: 24, opacity: 0, scale: 0.96 }, { y: 0, opacity: 1, scale: 1, duration: 0.45, ease: "back.out(1.6)" });
  }, [a.open]);

  useEffect(() => {
    if (!a.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") a.setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [a]);

  if (fullView) return null;
  const line = statusLine(a.status);

  return (
    <>
      {!a.open && (
        <button
          type="button"
          onClick={() => a.setOpen(true)}
          className="fixed bottom-28 right-4 z-50 flex items-center gap-2 rounded-full bg-panel/90 py-1.5 pl-1.5 pr-4 text-sm font-semibold text-slate-100 shadow-[0_10px_40px_-10px_#3df5ff80] ring-1 ring-cyan/40 backdrop-blur transition hover:ring-cyan md:bottom-8 md:right-6"
          aria-label="Ask the AgentOS assistant"
        >
          <Avatar2D state="idle" size={36} />
          <span className="hidden sm:inline">Ask AgentOS</span>
          <MessageCircleQuestion size={16} className="text-cyan sm:hidden" aria-hidden />
        </button>
      )}
      {a.open && (
        <div
          ref={panel}
          role="dialog"
          aria-label="AgentOS assistant"
          className="fixed inset-x-2 bottom-2 top-16 z-50 flex flex-col overflow-hidden rounded-3xl bg-panel/95 shadow-[0_30px_80px_-20px_#000c] ring-1 ring-white/10 backdrop-blur-xl sm:inset-x-auto sm:right-6 sm:top-auto sm:bottom-6 sm:h-[min(680px,calc(100vh-6rem))] sm:w-[420px]"
        >
          <div className="relative h-44 shrink-0 bg-[#060c0a] bg-[radial-gradient(ellipse_at_50%_42%,#34f5a033,transparent_65%)]">
            <Avatar state={a.avatar} className="relative h-full w-full" size={110} model={a.status?.avatar} />
            <div className="absolute inset-x-3 top-3 flex items-center gap-1">
              <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-[#34f5a0]">{STATE_LABEL[a.avatar]}</span>
              <span className="ml-auto" />
              <button type="button" onClick={a.reset} title="New conversation" aria-label="New conversation" className="rounded-lg p-1.5 text-white/75 hover:bg-white/10 hover:text-white">
                <Plus size={16} />
              </button>
              <button type="button" onClick={() => go("help", "ask")} title="Open the full view" aria-label="Open the full view" className="rounded-lg p-1.5 text-white/75 hover:bg-white/10 hover:text-white">
                <Expand size={15} />
              </button>
              <button type="button" onClick={() => a.setOpen(false)} title="Close (Esc)" aria-label="Close the assistant" className="rounded-lg p-1.5 text-white/75 hover:bg-white/10 hover:text-white">
                <X size={16} />
              </button>
            </div>
          </div>
          <p className={`shrink-0 truncate border-b border-white/10 px-3 py-1.5 text-center text-[11px] ${line.tone}`} title={line.text}>
            {line.text}
          </p>
          <Thread className="min-h-0 flex-1 px-3 py-3" />
          <div className="shrink-0 border-t border-white/10 p-3">
            <Composer autoFocus />
          </div>
        </div>
      )}
    </>
  );
}
