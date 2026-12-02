// The assistant's state, shared by the floating panel and the Help screen's full view.
// The avatar state is derived from what is really happening, in this order:
// listening (mic on) > thinking (request in flight) > speaking (voice or streaming text) >
// success / error (a short beat after an answer or failure) > greeting (just opened) > idle.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { askStream, assistantApi, type AnswerDone, type AssistantStatus, type StreamEvent } from "./client";
import { levels, listen, speak, stopSpeaking, unlockAudio, voiceSupport, type Listening } from "./voice";

export type AvatarState = "idle" | "greeting" | "listening" | "thinking" | "speaking" | "success" | "error";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  pending?: boolean;
  answer?: AnswerDone;
  error?: string;
  helpful?: boolean;
}

interface Assistant {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Greet and load status/suggestions without opening the floating panel (full view). */
  greet: () => void;
  messages: ChatMessage[];
  busy: boolean;
  avatar: AvatarState;
  status: AssistantStatus | null;
  suggestions: string[];
  ask: (text: string) => void;
  retry: () => void;
  stop: () => void;
  reset: () => void;
  rate: (messageId: string, helpful: boolean) => void;
  handoff: () => Promise<boolean>;
  // voice
  voice: ReturnType<typeof voiceSupport>;
  listening: boolean;
  transcript: string;
  voiceError: string | null;
  speakReplies: boolean;
  setSpeakReplies: (on: boolean) => void;
  talking: boolean;
  startListening: () => void;
  stopListening: () => void;
  stopTalking: () => void;
}

const Ctx = createContext<Assistant | null>(null);
const KEY = "agentos.assistant";
let counter = 0;
const nextId = () => `m${Date.now()}-${++counter}`;

function load(): { messages: ChatMessage[]; conversation: string | null; speak: boolean } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (saved) return { messages: (saved.messages ?? []).filter((m: ChatMessage) => !m.pending), conversation: saved.conversation ?? null, speak: Boolean(saved.speak) };
  } catch {
    /* start fresh */
  }
  return { messages: [], conversation: null, speak: false };
}

export function AssistantProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(load, []);
  const [open, setOpenState] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [conversation, setConversation] = useState<string | null>(initial.conversation);
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [beat, setBeat] = useState<"success" | "error" | "greeting" | null>(null);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakReplies, setSpeakReplies] = useState(initial.speak);
  const [talking, setTalking] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const mic = useRef<Listening | null>(null);
  const beatTimer = useRef(0);
  const lastQuestion = useRef("");
  const voice = useMemo(voiceSupport, []);

  useEffect(() => {
    sessionStorage.setItem(KEY, JSON.stringify({ messages: messages.slice(-40), conversation, speak: speakReplies }));
  }, [messages, conversation, speakReplies]);

  const flash = useCallback((kind: "success" | "error" | "greeting", ms: number) => {
    window.clearTimeout(beatTimer.current);
    setBeat(kind);
    beatTimer.current = window.setTimeout(() => setBeat(null), ms);
  }, []);

  const refresh = useCallback(() => {
    assistantApi.status().then(setStatus, () => setStatus(null));
    assistantApi.suggestions().then(setSuggestions, () => undefined);
  }, []);

  const greet = useCallback(() => {
    flash("greeting", 1600);
    refresh();
  }, [flash, refresh]);

  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      if (next) greet();
      else {
        mic.current?.stop();
        stopSpeaking();
      }
    },
    [greet],
  );

  // While the semantic index is still building, check again so the status line updates.
  useEffect(() => {
    if (!status || status.index.state !== "keyword" || !status.index.embedding_model) return;
    const id = window.setInterval(refresh, 5000);
    return () => window.clearInterval(id);
  }, [status, refresh]);

  const ask = useCallback(
    (raw: string) => {
      const text = raw.trim().slice(0, 1000);
      if (!text || busy) return;
      lastQuestion.current = text;
      stopSpeaking();
      if (speakReplies) unlockAudio(); // this is the click or key press that allows sound later
      setTalking(false);
      const reply: ChatMessage = { id: nextId(), role: "assistant", text: "", pending: true };
      setMessages((m) => [...m, { id: nextId(), role: "user", text }, reply]);
      setBusy(true);
      const controller = new AbortController();
      abort.current = controller;
      const update = (patch: Partial<ChatMessage>) => setMessages((m) => m.map((x) => (x.id === reply.id ? { ...x, ...patch } : x)));
      const onEvent = (event: StreamEvent) => {
        if (event.type === "status" && event.conversation_id) setConversation(event.conversation_id);
        if (event.type === "token") {
          setStreaming(true);
          levels.mouth = 0.9; // the text "speaks" as it arrives
          setMessages((m) => m.map((x) => (x.id === reply.id ? { ...x, text: x.text + event.text } : x)));
        }
        if (event.type === "done") {
          update({ text: event.answer.text, pending: false, answer: event.answer, id: event.answer.message_id || reply.id });
          setConversation(event.answer.conversation_id);
          if (event.answer.suggestions.length) setSuggestions(event.answer.suggestions);
          flash(event.answer.mode === "unknown" ? "error" : "success", 1400);
          if (speakReplies && event.answer.text && (voice.speak || status?.voice.provider === "elevenlabs")) {
            void speak(event.answer.text, { onStart: () => setTalking(true), onEnd: () => setTalking(false) }, status?.voice.provider ?? "browser");
          }
        }
        if (event.type === "error") {
          update({ pending: false, error: event.message });
          flash("error", 2200);
        }
      };
      askStream(text, conversation, onEvent, controller.signal)
        .catch((e: unknown) => {
          if ((e as Error)?.name === "AbortError") update({ pending: false, error: "Stopped." });
          else {
            update({ pending: false, error: "Couldn't reach AgentOS. Check that it is running, then retry." });
            flash("error", 2200);
          }
        })
        .finally(() => {
          setBusy(false);
          setStreaming(false);
          levels.mouth = 0;
          abort.current = null;
        });
    },
    [busy, conversation, flash, speakReplies, voice.speak, status],
  );

  const retry = useCallback(() => {
    if (!lastQuestion.current || busy) return;
    setMessages((m) => (m.at(-1)?.error ? m.slice(0, -2) : m));
    ask(lastQuestion.current);
  }, [ask, busy]);

  const startListening = useCallback(() => {
    if (listening) return;
    stopSpeaking();
    setVoiceError(null);
    setTranscript("");
    const session = listen({
      onText: setTranscript,
      onFinal: (text) => {
        setTranscript("");
        ask(text);
      },
      onError: (message) => {
        setVoiceError(message);
        flash("error", 2200);
      },
      onEnd: () => {
        setListening(false);
        mic.current = null;
      },
    });
    if (session) {
      mic.current = session;
      setListening(true);
    }
  }, [ask, flash, listening]);

  const value: Assistant = {
    open,
    setOpen,
    greet,
    messages,
    busy,
    avatar: listening ? "listening" : busy && !streaming ? "thinking" : talking || streaming ? "speaking" : (beat ?? "idle"),
    status,
    suggestions,
    ask,
    retry,
    stop: () => abort.current?.abort(),
    reset: () => {
      abort.current?.abort();
      stopSpeaking();
      setMessages([]);
      setConversation(null);
    },
    rate: (messageId, helpful) => {
      setMessages((m) => m.map((x) => (x.id === messageId ? { ...x, helpful } : x)));
      void assistantApi.feedback(messageId, helpful).catch(() => undefined);
    },
    handoff: async () => {
      if (!conversation) return false;
      try {
        await assistantApi.handoff(conversation);
        return true;
      } catch {
        return false;
      }
    },
    voice,
    listening,
    transcript,
    voiceError,
    speakReplies,
    setSpeakReplies: (on) => {
      setSpeakReplies(on);
      if (on) unlockAudio();
      else stopSpeaking();
    },
    talking,
    startListening,
    stopListening: () => mic.current?.stop(),
    stopTalking: () => {
      stopSpeaking();
      setTalking(false);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAssistant(): Assistant {
  const value = useContext(Ctx);
  if (!value) throw new Error("AssistantProvider missing");
  return value;
}
