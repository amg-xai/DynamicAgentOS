import { api, type AccountInfo } from "@/api";
import { useDeck } from "@/lib/deck";
import { useAction, useApi } from "@/lib/hooks";
import { Button, ErrorBox, Mono, Panel, ScreenTitle, timeAgo } from "@/ui";

const LOOK: Record<AccountInfo["status"], { label: string; color: string }> = {
  ok: { label: "Working", color: "#34d399" },
  attention: { label: "Needs you", color: "#ffb020" },
  off: { label: "Not set up", color: "#64748b" },
  info: { label: "Info", color: "#3df5ff" },
};

function AccountCard({ account }: { account: AccountInfo }) {
  const look = LOOK[account.status];
  return (
    <div
      className="rounded-xl border border-white/10 bg-white/[0.03] p-4"
      style={{ boxShadow: `inset 3px 0 0 ${look.color}` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-semibold text-slate-100">{account.name}</div>
          <div className="text-xs text-slate-400">{account.used_for}</div>
        </div>
        <span
          className="rounded-full px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-wider"
          style={{ color: look.color, background: `${look.color}1f` }}
        >
          {look.label}
        </span>
      </div>
      {account.identity && (
        <div className="mt-3 text-sm">
          <span className="text-slate-500">Account: </span>
          <Mono className="text-slate-200">{account.identity}</Mono>
        </div>
      )}
      <p className="mt-2 text-sm text-slate-300">{account.detail}</p>
      {account.fix && (
        <p className="mt-2 text-sm" style={{ color: look.color }}>
          → {account.fix}
        </p>
      )}
    </div>
  );
}

/** Every account AgentOS uses, whose it is, and what needs you. Read-only. */
export default function Accounts() {
  const report = useApi(() => api.accounts(), []);
  const { busy, run } = useAction();
  const deck = useDeck();
  const desktop = Boolean(deck.status?.desktop_session);
  const refresh = async () => {
    await run(() => api.refreshAccounts(), "Accounts checked again");
    await report.reload();
  };
  const accounts = report.data?.accounts ?? [];
  const needs = accounts.filter((a) => a.status === "attention");
  const rest = accounts.filter((a) => a.status !== "attention");
  const signIn = accounts.find((a) => a.id === "sign_in");
  const canSignOut =
    !desktop && signIn !== undefined && signIn.status !== "info";
  return (
    <div className="space-y-6">
      <ScreenTitle kicker="Who your agents act as" title="Accounts">
        Every account AgentOS uses, which identity it runs as, and what needs
        you. Nothing here changes an account.
      </ScreenTitle>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          onClick={() => void refresh()}
          disabled={busy}
        >
          {busy ? "Checking…" : "Check again"}
        </Button>
        {report.data && (
          <span className="text-sm text-slate-400">
            {needs.length
              ? `${needs.length} need${needs.length === 1 ? "s" : ""} you`
              : "Everything is working"}{" "}
            · checked {timeAgo(report.data.checked_at)}
          </span>
        )}
        {canSignOut && (
          <a
            href="/logout"
            className="ml-auto rounded-lg px-3 py-1.5 text-sm text-slate-300 ring-1 ring-white/15 hover:bg-white/5"
          >
            Sign out
          </a>
        )}
      </div>
      <ErrorBox error={report.error} />
      {!report.data && !report.error && (
        <p className="text-sm text-slate-400">Asking each service…</p>
      )}
      {needs.length > 0 && (
        <Panel title="Needs you">
          <div className="grid gap-3 md:grid-cols-2">
            {needs.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
          </div>
        </Panel>
      )}
      {rest.length > 0 && (
        <Panel title="All accounts">
          <div className="grid gap-3 md:grid-cols-2">
            {rest.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
