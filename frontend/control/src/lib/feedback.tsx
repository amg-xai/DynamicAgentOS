// Every user action answers: a toast for success, the API's own message for failure.
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";

type Kind = "ok" | "error" | "info";
interface Toast {
  id: number;
  kind: Kind;
  title: string;
  body?: string;
  action?: { label: string; run: () => void };
}
type Notify = (toast: Omit<Toast, "id">) => void;

const FeedbackContext = createContext<Notify>(() => {});
const COLOR: Record<Kind, string> = { ok: "#34d399", error: "#f43f5e", info: "#3df5ff" };
const ICON: Record<Kind, string> = { ok: "✓", error: "!", info: "i" };
let counter = 0;

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  const notify = useCallback<Notify>((toast) => {
    const id = ++counter;
    setToasts((t) => [...t.slice(-3), { ...toast, id }]);
    window.setTimeout(() => dismiss(id), toast.kind === "error" ? 9000 : 5000);
  }, []);
  return (
    <FeedbackContext.Provider value={notify}>
      {children}
      <div className="fixed bottom-36 right-4 z-[70] flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2" role="status" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40 }}
              className="glass flex gap-3 rounded-xl p-3"
              style={{ boxShadow: `inset 3px 0 0 ${COLOR[t.kind]}, 0 20px 40px -20px #000` }}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-void" style={{ background: COLOR[t.kind] }}>
                {ICON[t.kind]}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-white">{t.title}</div>
                {t.body && <div className="mt-0.5 break-words text-xs text-slate-400">{t.body}</div>}
                {t.action && (
                  <button
                    type="button"
                    className="mt-1.5 text-xs font-semibold text-cyan hover:underline"
                    onClick={() => {
                      t.action!.run();
                      dismiss(t.id);
                    }}
                  >
                    {t.action.label} →
                  </button>
                )}
              </div>
              <button type="button" className="self-start text-slate-500 hover:text-white" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                ✕
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </FeedbackContext.Provider>
  );
}

export const useFeedback = () => useContext(FeedbackContext);
