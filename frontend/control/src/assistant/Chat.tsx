// The conversation and the composer, shared by the floating panel and the Help screen.
import gsap from "gsap";
import { BookOpen, Mic, MicOff, RotateCcw, Send, Square, ThumbsDown, ThumbsUp, Volume2, VolumeX, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useFeedback } from "@/lib/feedback";
import { go } from "@/lib/router";
import type { AnswerAction, AnswerMode, AnswerSource } from "./client";
import { useAssistant, type ChatMessage } from "./store";

const MODE_LABEL: Record<AnswerMode, string> = {
  faq: "From the FAQ",
  model: "AI answer from the docs",
  extractive: "From the docs",
  unknown: "Not in the docs",
  action: "",
  smalltalk: "",
};

function followLink(link: string) {
  if (link.startsWith("#/")) window.location.hash = link.slice(1);
}

function Sources({ sources }: { sources: AnswerSource[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!sources.length) return null;
  const shown = sources.find((s) => s.id === open);
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-1.5">
        {sources.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => (s.link.startsWith("#/") ? followLink(s.link) : setOpen(open === s.id ? null : s.id))}
            className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-slate-300 ring-1 ring-white/10 hover:text-cyan hover:ring-cyan/50"
            title={s.link.startsWith("#/") ? `Open ${s.label}` : `Show the passage from ${s.link}`}
          >
            <BookOpen size={11} aria-hidden /> <span className="truncate">{s.label}</span>
          </button>
        ))}
      </div>
      {shown && (
        <p className="mt-1.5 rounded-lg bg-white/[0.03] p-2 text-[11px] leading-relaxed text-slate-400 ring-1 ring-white/5">
          <span className="font-mono text-slate-500">{shown.link}</span> · {shown.excerpt}…
        </p>
      )}
    </div>
  );
}

function Actions({ actions }: { actions: AnswerAction[] }) {
  const { handoff, setOpen } = useAssistant();
  const notify = useFeedback();
  if (!actions.length) return null;
  const run = async (a: AnswerAction) => {
    if (a.kind === "open" && a.screen) go(a.screen);
    if (a.kind === "start" && a.role) go("roles", a.role, a.goal ? { goal: a.goal } : undefined);
    if (a.kind === "faq" && a.link) followLink(a.link);
    if (a.kind === "handoff") {
      const ok = await handoff();
      notify(ok ? { kind: "ok", title: "Sent to the operator", body: "Your conversation is in their inbox." } : { kind: "error", title: "Couldn't send it", body: "Ask a question first, then try again." });
      return;
    }
    if (a.kind !== "faq") setOpen(false);
  };
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {actions.map((a) => (
        <button key={a.label} type="button" onClick={() => void run(a)} className="rounded-lg bg-cyan/15 px-2.5 py-1 text-xs font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25">
          {a.label} →
        </button>
      ))}
    </div>
  );
}

function Bubble({ message, last }: { message: ChatMessage; last: boolean }) {
  const { rate, retry, busy } = useAssistant();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current && last) gsap.fromTo(ref.current, { y: 12, opacity: 0 }, { y: 0, opacity: 1, duration: 0.35, ease: "power2.out" });
  }, [last]);
  if (message.role === "user")
    return (
      <div ref={ref} className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-cyan/15 px-3.5 py-2 text-sm text-slate-100 ring-1 ring-cyan/25">
        {message.text}
      </div>
    );
  const a = message.answer;
  const label = a ? MODE_LABEL[a.mode] : "";
  return (
    <div ref={ref} className="max-w-[92%] rounded-2xl rounded-bl-md bg-white/[0.04] px-3.5 py-2.5 ring-1 ring-white/10">
      {message.pending && !message.text ? (
        <div className="assistant-dots py-1 text-violet-300" aria-label="Thinking">
          <span />
          <span />
          <span />
        </div>
      ) : message.error ? (
        <div className="text-sm text-bad">
          {message.error}{" "}
          {last && !busy && (
            <button type="button" onClick={retry} className="ml-1 inline-flex items-center gap-1 text-xs font-semibold text-cyan hover:underline">
              <RotateCcw size={12} aria-hidden /> Retry
            </button>
          )}
        </div>
      ) : (
        <div className="prose-agent text-sm">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>
        </div>
      )}
      {a && (
        <>
          <Sources sources={a.sources} />
          <Actions actions={a.actions} />
          {a.note && <p className="mt-1.5 text-[11px] text-slate-500">{a.note}</p>}
          <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
            {label && <span className={a.mode === "unknown" ? "text-amber" : a.mode === "model" ? "text-violet-300" : "text-slate-400"}>{label}</span>}
            {a.message_id && a.mode !== "action" && a.mode !== "smalltalk" && (
              <span className="ml-auto flex gap-1">
                <button type="button" aria-label="Helpful" aria-pressed={message.helpful === true} onClick={() => rate(message.id, true)} className={`rounded p-1 hover:text-ok ${message.helpful === true ? "text-ok" : ""}`}>
                  <ThumbsUp size={12} />
                </button>
                <button type="button" aria-label="Not helpful" aria-pressed={message.helpful === false} onClick={() => rate(message.id, false)} className={`rounded p-1 hover:text-bad ${message.helpful === false ? "text-bad" : ""}`}>
                  <ThumbsDown size={12} />
                </button>
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function Thread({ className }: { className?: string }) {
  const { messages, suggestions, ask, busy } = useAssistant();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [messages]);
  return (
    <div className={`space-y-3 overflow-y-auto ${className ?? ""}`} aria-live="polite" aria-relevant="additions">
      {!messages.length && (
        <div className="rounded-2xl bg-white/[0.03] p-3.5 text-sm text-slate-300 ring-1 ring-white/10">
          Hi! I answer questions about AgentOS from its own documentation, with sources. Try one of these, or ask your own.
        </div>
      )}
      {messages.map((m, i) => (
        <Bubble key={m.id} message={m} last={i === messages.length - 1} />
      ))}
      {!busy && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {suggestions.slice(0, 4).map((s) => (
            <button key={s} type="button" onClick={() => ask(s)} className="rounded-full px-2.5 py-1 text-left text-xs text-slate-300 ring-1 ring-white/15 hover:text-cyan hover:ring-cyan/50">
              <Sparkles size={11} className="mr-1 inline" aria-hidden />
              {s}
            </button>
          ))}
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

export function Composer({ autoFocus = false }: { autoFocus?: boolean }) {
  const a = useAssistant();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    if (a.transcript) setText(a.transcript);
  }, [a.transcript]);
  const send = () => {
    if (!text.trim() || a.busy) return;
    a.ask(text);
    setText("");
  };
  return (
    <div className="space-y-1.5">
      {a.voiceError && <p className="text-[11px] text-amber">{a.voiceError}</p>}
      <div className="flex items-end gap-2 rounded-2xl bg-white/[0.04] p-2 ring-1 ring-white/10 focus-within:ring-cyan/60">
        <textarea
          ref={input}
          rows={1}
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={a.listening ? "Listening… speak now" : "Ask about AgentOS…"}
          aria-label="Ask the AgentOS assistant"
          className="max-h-28 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-slate-100 outline-none placeholder:text-slate-500"
        />
        {a.voice.listen && (
          <button
            type="button"
            onClick={a.listening ? a.stopListening : a.startListening}
            aria-pressed={a.listening}
            aria-label={a.listening ? "Stop listening" : "Ask by voice"}
            title={a.listening ? "Stop listening" : "Ask by voice (your browser asks for microphone access)"}
            className={`grid h-9 w-9 place-items-center rounded-xl ring-1 transition ${a.listening ? "bg-violet/30 text-violet-200 ring-violet/60" : "text-slate-300 ring-white/15 hover:text-cyan"}`}
          >
            {a.listening ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
        )}
        {a.busy ? (
          <button type="button" onClick={a.stop} aria-label="Stop" className="grid h-9 w-9 place-items-center rounded-xl bg-white/10 text-slate-200 hover:bg-white/20">
            <Square size={14} />
          </button>
        ) : (
          <button type="button" onClick={send} disabled={!text.trim()} aria-label="Send" className="grid h-9 w-9 place-items-center rounded-xl bg-cyan text-void transition disabled:opacity-30">
            <Send size={15} />
          </button>
        )}
      </div>
      <div className="flex items-center gap-3 px-1 text-[11px] text-slate-500">
        {a.voice.speak || a.status?.voice.provider === "elevenlabs" ? (
          <button
            type="button"
            onClick={() => a.setSpeakReplies(!a.speakReplies)}
            aria-pressed={a.speakReplies}
            title={a.status?.voice.reason || "Answers are read aloud by an ElevenLabs voice"}
            className="inline-flex items-center gap-1 hover:text-cyan"
          >
            {a.speakReplies ? <Volume2 size={12} /> : <VolumeX size={12} />} {a.speakReplies ? "Reading answers aloud" : "Read answers aloud"}
            <span className="text-slate-600">· {a.status?.voice.provider === "elevenlabs" ? "ElevenLabs voice" : "browser voice"}</span>
          </button>
        ) : (
          <span>Voice replies aren't supported in this browser.</span>
        )}
        {a.talking && (
          <button type="button" onClick={a.stopTalking} className="text-cyan hover:underline">
            Stop speaking
          </button>
        )}
        <span className="ml-auto">Enter to send · Shift+Enter for a new line</span>
      </div>
    </div>
  );
}
