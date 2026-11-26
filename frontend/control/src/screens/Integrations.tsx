import { motion } from "motion/react";
import { api, type SiteCategory } from "@/api";
import { useDeck } from "@/lib/deck";
import { useAction, useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { Empty, ErrorBox, Field, inputClass, Mono, Panel, ScreenTitle, STATUS_COLOR, StatusPill, timeAgo } from "@/ui";

const SOURCE_LABEL: Record<string, string> = { live: "live", cache: "cached", fixture: "offline sample" };
const CATEGORY_LABEL: Record<SiteCategory, string> = { grocery: "Grocery store", travel: "Travel site", shopping: "Shopping site" };

/** Where agents hand you off to. They build a search link; you open it and act yourself. */
function SitePicker() {
  const sites = useApi(() => api.sites(), []);
  const { busy, run } = useAction();
  const choose = async (category: SiteCategory, siteId: string) => {
    const name = sites.data?.sites.find((s) => s.id === siteId)?.name;
    await run(
      () => (siteId ? api.chooseSite(category, siteId) : api.clearSite(category)),
      siteId ? `${CATEGORY_LABEL[category]}: ${name}` : `${CATEGORY_LABEL[category]} cleared`,
    );
    await sites.reload();
  };
  if (!sites.data) return <ErrorBox error={sites.error} />;
  const data = sites.data;
  return (
    <Panel title="Destination sites">
      <p className="mb-4 text-sm text-slate-400">
        Agents never order or book. They build a search link on the site you choose and you open it yourself.
        Sites marked <em>open only</em> have no verified search link, so only their home page opens.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        {(Object.keys(CATEGORY_LABEL) as SiteCategory[]).map((category) => (
          <Field key={category} label={CATEGORY_LABEL[category]}>
            <select className={inputClass} disabled={busy} value={data.preferred[category] ?? ""} onChange={(e) => void choose(category, e.target.value)}>
              <option value="" className="bg-void">
                No preference
              </option>
              {data.sites
                .filter((s) => s.category === category)
                .map((s) => (
                  <option key={s.id} value={s.id} className="bg-void">
                    {s.name}
                    {s.search_url ? "" : " (open only)"}
                  </option>
                ))}
            </select>
          </Field>
        ))}
      </div>
      <ul className="mt-4 grid gap-1.5 text-xs text-slate-500 md:grid-cols-2">
        {data.sites.map((s) => (
          <li key={s.id} title={s.note ?? undefined}>
            <span className="text-slate-300">{s.name}</span> · {s.domain} ·{" "}
            {s.verified ? `search link verified ${s.verified}` : <span className="text-amber">open only, unverified</span>}
            {s.automation === "forbidden" && (
              <span className="text-slate-600" title={s.automation_evidence ?? undefined}>
                {" "}· no automation (site terms)
              </span>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export default function Integrations() {
  const deck = useDeck();
  const { lite } = usePerf();
  const events = useApi(() => api.integrationEvents(), [], 10_000);
  return (
    <div className="space-y-8">
      <ScreenTitle kicker="Sensor array" title="Integrations" />
      <p className="-mt-4 max-w-2xl text-sm text-slate-400">
        Modes come from environment variables (offline by default). Only the variable <em>names</em> are shown here;
        secret values never reach the browser.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" style={{ perspective: 1000 }}>
        {deck.health.map((h, i) => {
          const color = STATUS_COLOR[h.status] ?? "#94a3b8";
          return (
            <motion.div
              key={h.provider}
              initial={{ opacity: 0, rotateX: -20, y: 20 }}
              animate={{ opacity: 1, rotateX: 0, y: 0 }}
              transition={{ delay: i * 0.05 }}
              whileHover={lite ? undefined : { rotateY: 8, rotateX: -6, scale: 1.02 }}
              className="glass rounded-2xl p-5"
              style={{ boxShadow: `inset 0 1px 0 ${color}33, 0 0 40px -25px ${color}` }}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold capitalize text-white">{h.provider.replaceAll("_", " ")}</span>
                <StatusPill status={h.status} />
              </div>
              <div className="mt-1 font-mono text-[11px] uppercase tracking-widest text-slate-500">mode: {h.mode}</div>
              <p className="mt-3 text-sm text-slate-400">{h.detail}</p>
              {h.credentials.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {h.credentials.map((c) => (
                    <span key={c} className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                      {c}
                    </span>
                  ))}
                </div>
              )}
            </motion.div>
          );
        })}
      </div>
      <SitePicker />
      <Panel title="Latest provider calls">
        <ErrorBox error={events.error} />
        {events.data?.length === 0 && <Empty>No provider calls recorded yet.</Empty>}
        {events.data && events.data.length > 0 && (
          <div className="overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2 pr-4">When</th>
                  <th className="pr-4">Provider</th>
                  <th className="pr-4">Operation</th>
                  <th className="pr-4">Mode</th>
                  <th className="pr-4">Source</th>
                  <th className="pr-4">Outcome</th>
                  <th className="text-right">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {events.data.map((e, i) => (
                  <tr key={i} className="text-slate-300">
                    <td className="py-2 pr-4">
                      <Mono>{timeAgo(e.timestamp)}</Mono>
                    </td>
                    <td className="pr-4">{e.provider}</td>
                    <td className="pr-4 font-mono text-xs">{e.operation}</td>
                    <td className="pr-4">{e.mode}</td>
                    <td className="pr-4">{SOURCE_LABEL[e.source] ?? e.source}</td>
                    <td className="pr-4" style={{ color: e.outcome === "ok" ? "#34d399" : "#f43f5e" }}>
                      {e.outcome}
                      {e.error_category ? ` (${e.error_category})` : ""}
                    </td>
                    <td className="text-right font-mono text-xs">{e.latency_ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
