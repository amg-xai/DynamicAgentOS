// FAQ assistant API: a streamed ask (Server-Sent Events over fetch) plus status and admin.
import { del, get, post, put } from "@/api";

export type AnswerMode = "faq" | "model" | "extractive" | "unknown" | "action" | "smalltalk";

export interface AnswerSource {
  id: string;
  label: string;
  link: string;
  kind: "faq" | "doc" | "role" | "upload";
  excerpt: string;
}

export interface AnswerAction {
  kind: "open" | "start" | "handoff" | "faq";
  label: string;
  screen?: string;
  role?: string;
  goal?: string;
  link?: string;
}

export interface AnswerDone {
  text: string;
  mode: AnswerMode;
  intent: string;
  sources: AnswerSource[];
  actions: AnswerAction[];
  suggestions: string[];
  note: string;
  conversation_id: string;
  message_id: string;
  latency_ms: number;
}

export interface AssistantStatus {
  mode: "demo" | "live";
  model: { ready: boolean; reason: string; left: number; total: number; model?: string };
  index: { state: "empty" | "keyword" | "semantic"; semantic: boolean; embedding_model: string | null; chunks: number; by_kind: Record<string, number>; error: string };
  can_admin: boolean;
  voice: { provider: "elevenlabs" | "browser"; reason: string };
  /** Your own 3D model (a .glb in .agentos/avatars), with the credits its licence asks for. */
  avatar: AvatarModelInfo | null;
}

export interface AvatarModelInfo {
  file: string;
  size: number;
  title: string;
  author: string;
  license: string;
  source: string;
}

export type StreamEvent =
  | { type: "status"; state: "thinking" | "answering"; conversation_id?: string; mode?: AnswerMode }
  | { type: "token"; text: string }
  | { type: "done"; answer: AnswerDone }
  | { type: "error"; message: string };

/** Ask a question; events arrive as the server sends them. Abort with the signal. */
export async function askStream(message: string, conversationId: string | null, onEvent: (e: StreamEvent) => void, signal?: AbortSignal): Promise<void> {
  const response = await fetch("/assistant/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ message, conversation_id: conversationId }),
    signal,
  });
  if (!response.ok || !response.body) {
    let detail = response.statusText;
    try {
      const data = await response.json();
      detail = typeof data.detail === "string" ? data.detail : "Request failed";
    } catch {
      /* keep status text */
    }
    onEvent({ type: "error", message: response.status === 429 ? detail : `The assistant is unavailable (${detail}).` });
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const kind = /^event: (\w+)/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!kind || !data) continue;
      const payload = JSON.parse(data);
      if (kind === "done") onEvent({ type: "done", answer: payload as AnswerDone });
      else if (kind === "token") onEvent({ type: "token", text: payload.text });
      else if (kind === "status") onEvent({ type: "status", ...payload });
      else if (kind === "error") onEvent({ type: "error", message: payload.message });
    }
  }
}

export interface AdminFaq {
  id: string;
  category: string;
  question: string;
  answer: string;
}

export interface Analytics {
  days: number;
  questions: number;
  conversations: number;
  per_day: { day: string; questions: number }[];
  top_questions: { question: string; count: number }[];
  answer_modes: Partial<Record<AnswerMode, number>>;
  model_calls: number;
  unanswered_open: number;
  median_latency_ms: number;
  helpful_rate: number | null;
}

export const assistantApi = {
  status: () => get<AssistantStatus>("/assistant/status"),
  suggestions: () => get<string[]>("/assistant/suggestions"),
  feedback: (messageId: string, helpful: boolean) => post<{ ok: boolean }>("/assistant/feedback", { message_id: messageId, helpful }),
  handoff: (conversationId: string) => post<{ ok: boolean }>("/assistant/handoff", { conversation_id: conversationId }),
  faqs: () => get<AdminFaq[]>("/assistant/faqs"),
  saveFaq: (faq: Omit<AdminFaq, "id"> & { id?: string }) =>
    faq.id ? put<AdminFaq>(`/assistant/faqs/${faq.id}`, faq) : post<AdminFaq>("/assistant/faqs", faq),
  deleteFaq: (id: string) => del<void>(`/assistant/faqs/${id}`),
  documents: () => get<{ id: string; name: string; size: number; created_at: string }[]>("/assistant/documents"),
  addDocument: (name: string, content: string) => post<{ id: string }>("/assistant/documents", { name, content }),
  deleteDocument: (id: string) => del<void>(`/assistant/documents/${id}`),
  rebuild: () => post<AssistantStatus["index"]>("/assistant/index/rebuild"),
  conversations: () => get<{ id: string; title: string; updated_at: string; messages: number }[]>("/assistant/conversations"),
  conversation: (id: string) =>
    get<{ id: string; role: "user" | "assistant"; text: string; mode: string; created_at: string; helpful: number | null }[]>(`/assistant/conversations/${id}`),
  unanswered: () => get<{ id: string; question: string; created_at: string }[]>("/assistant/unanswered"),
  resolve: (id: string) => post<{ ok: boolean }>(`/assistant/unanswered/${id}/resolve`),
  analytics: () => get<Analytics>("/assistant/analytics"),
};
