import { motion } from "motion/react";
import { api } from "@/api";
import { useDeck } from "@/lib/deck";
import { useAction, useApi } from "@/lib/hooks";
import { go } from "@/lib/router";
import { Button, Empty, ErrorBox, Mono, Panel, ScreenTitle, timeAgo } from "@/ui";

const LEVEL_COLOR = { info: "#3df5ff", action_required: "#ffb020", warning: "#f43f5e" } as const;

export default function Memory() {
  const deck = useDeck();
  const preferences = useApi(() => api.preferences(), []);
  const reminders = useApi(() => api.reminders(), [], 30_000);
  const { busy, error, run } = useAction();
  const act = async (fn: () => Promise<unknown>, reload: () => Promise<void>, message: string) => {
    await run(fn, message);
    await reload();
    deck.refresh();
  };

  return (
    <div className="space-y-8">
      <ScreenTitle kicker="Long-term memory" title="Memory" />
      <ErrorBox error={error} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title={`Notifications (${deck.notifications.filter((n) => !n.read).length} unread)`}>
          {deck.notifications.length === 0 && <Empty>Nothing yet.</Empty>}
          <ul className="max-h-[34rem] space-y-2 overflow-auto pr-1">
            {deck.notifications.map((n, i) => (
              <motion.li
                key={n.id}
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: n.read ? 0.55 : 1, x: 0 }}
                transition={{ delay: Math.min(i * 0.03, 0.3) }}
                className="rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/5"
                style={{ borderLeft: `3px solid ${LEVEL_COLOR[n.level]}` }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-medium text-white">{n.title}</div>
                  <Mono>{timeAgo(n.created_at)}</Mono>
                </div>
                {n.body && <p className="mt-1 whitespace-pre-line text-xs text-slate-400">{n.body}</p>}
                <div className="mt-2 flex gap-2">
                  {n.action_id && (
                    <Button variant="amber" className="px-2.5 py-1 text-xs" onClick={() => go("approvals")}>
                      Review action
                    </Button>
                  )}
                  {n.mission_id && (
                    <Button className="px-2.5 py-1 text-xs" onClick={() => go("missions", n.mission_id)}>
                      Mission
                    </Button>
                  )}
                  {!n.read && (
                    <Button className="px-2.5 py-1 text-xs" disabled={busy} onClick={() => void act(() => api.markRead(n.id), async () => {}, "Marked as read")}>
                      Mark read
                    </Button>
                  )}
                </div>
              </motion.li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-6">
          <Panel title="Upcoming reminders">
            <ErrorBox error={reminders.error} />
            {reminders.data?.length === 0 && <Empty>No pending reminders.</Empty>}
            <ul className="max-h-80 divide-y divide-white/5 overflow-auto">
              {reminders.data?.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-2">
                  <Mono className="w-36 shrink-0">{new Date(r.due_at).toLocaleString()}</Mono>
                  <span className="min-w-0 flex-1 truncate text-sm text-slate-200">{r.title}</span>
                  <Button className="px-2 py-1 text-xs" disabled={busy} onClick={() => void act(() => api.deleteReminder(r.id), reminders.reload, `Reminder “${r.title}” deleted`)}>
                    Delete
                  </Button>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Learned preferences">
            <ErrorBox error={preferences.error} />
            {preferences.data?.length === 0 && <Empty>No preferences saved.</Empty>}
            <ul className="divide-y divide-white/5">
              {preferences.data?.map((p) => (
                <li key={`${p.role_id}/${p.key}`} className="flex items-start gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-slate-200">
                      <span className="text-slate-500">{p.role_id} /</span> {p.key}
                    </div>
                    <Mono className="block truncate">{JSON.stringify(p.value)}</Mono>
                  </div>
                  <Button className="px-2 py-1 text-xs" disabled={busy} onClick={() => void act(() => api.deletePreference(p.role_id, p.key), preferences.reload, `Forgot ${p.role_id} / ${p.key}`)}>
                    Forget
                  </Button>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
