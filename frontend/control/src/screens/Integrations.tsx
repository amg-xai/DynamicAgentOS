// Integrations: one red sheet. A hero with a warning tape, a hooded figure holding its
// head, draggable stickers and a pixel headline that types itself; then the providers,
// the phone link, destination sites and provider calls, every heading typing in as it
// scrolls into view and every card dropping in and floating like a sticker.
import {
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { motion, useInView } from "motion/react";
import { api, get, post, type SiteCategory } from "@/api";
import {
  BadgeSticker,
  FlowerSticker,
  Hoodie,
  OvalSticker,
  RobotSticker,
} from "@/components/Hoodie";
import PixelText, { Typed } from "@/components/PixelText";
import "@/components/pixel.css";
import { useDeck } from "@/lib/deck";
import { useAction, useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import {
  Button,
  ErrorBox,
  Field,
  inputClass,
  Mono,
  STATUS_COLOR,
  timeAgo,
} from "@/ui";

const SOURCE_LABEL: Record<string, string> = {
  live: "live",
  cache: "cached",
  fixture: "offline sample",
};
const CATEGORY_LABEL: Record<SiteCategory, string> = {
  grocery: "Grocery store",
  travel: "Travel site",
  shopping: "Shopping site",
};
// Ribbon colours per provider status: [tape, text].
const TAPE: Record<string, [string, string]> = {
  ready: ["#2440ff", "#a6f04a"],
  offline: ["#ffd21f", "#1d1d1d"],
  degraded: ["#ff8a1f", "#1d1d1d"],
  missing_credentials: ["#f4f1ea", "#d0101a"],
};

const pad = (n: number) => String(n).padStart(3, "0");
const jump = (id: string) =>
  document
    .getElementById(id)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });

function Tape({
  text,
  className = "",
  style,
}: {
  text: string;
  className?: string;
  style?: CSSProperties;
}) {
  const run = `${text} `.repeat(6);
  return (
    <div className={className} style={style} aria-hidden>
      <div className="px-tape-run">
        <span>{run}</span>
        <span>{run}</span>
      </div>
    </div>
  );
}

/** A black card with a pixel title that types in when it scrolls into view. */
function PxPanel({ title, children }: { title: string; children: ReactNode }) {
  const { lite } = usePerf();
  return (
    <motion.section
      className="px-panel"
      initial={lite ? false : { opacity: 0, y: 30, rotate: -1.2 }}
      whileInView={{ opacity: 1, y: 0, rotate: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ type: "spring", stiffness: 140, damping: 16 }}
    >
      <h2 className="px-panel-title">
        <PixelText text={title} px={3.4} still={lite} speed={35} />
      </h2>
      {children}
    </motion.section>
  );
}

function SectionHead({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  const { lite } = usePerf();
  return (
    <div className="px-section-head">
      <h2>
        <PixelText text={title} still={lite} caret />
      </h2>
      {children}
    </div>
  );
}

/** Where agents hand you off to. They build a search link; you open it and act yourself. */
function SitePicker() {
  const sites = useApi(() => api.sites(), []);
  const { busy, run } = useAction();
  const choose = async (category: SiteCategory, siteId: string) => {
    const name = sites.data?.sites.find((s) => s.id === siteId)?.name;
    await run(
      () =>
        siteId ? api.chooseSite(category, siteId) : api.clearSite(category),
      siteId
        ? `${CATEGORY_LABEL[category]}: ${name}`
        : `${CATEGORY_LABEL[category]} cleared`,
    );
    await sites.reload();
  };
  if (!sites.data) return <ErrorBox error={sites.error} />;
  const data = sites.data;
  return (
    <PxPanel title="Destination sites">
      <p className="mb-4 text-sm text-slate-400">
        Agents never order or book. They build a search link on the site you
        choose and you open it yourself. Sites marked <em>open only</em> have no
        verified search link, so only their home page opens.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        {(Object.keys(CATEGORY_LABEL) as SiteCategory[]).map((category) => (
          <Field key={category} label={CATEGORY_LABEL[category]}>
            <select
              className={inputClass}
              disabled={busy}
              value={data.preferred[category] ?? ""}
              onChange={(e) => void choose(category, e.target.value)}
            >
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
            {s.verified ? (
              `search link verified ${s.verified}`
            ) : (
              <span className="text-amber">open only, unverified</span>
            )}
            {s.automation === "forbidden" && (
              <span
                className="text-slate-600"
                title={s.automation_evidence ?? undefined}
              >
                {" "}
                · no automation (site terms)
              </span>
            )}
          </li>
        ))}
      </ul>
    </PxPanel>
  );
}

type PhoneStatus = {
  configured: boolean;
  linked: boolean;
  link_code?: string | null;
  reason?: string;
};

/** Approve from your phone: link a Telegram bot once, then approvals arrive there. */
function PhoneLink() {
  const phone = useApi(() => get<PhoneStatus>("/phone"), [], 5_000);
  const { busy, error, run } = useAction();
  const p = phone.data;
  return (
    <PxPanel title="Approve from your phone">
      {!p ? (
        <ErrorBox error={phone.error} />
      ) : !p.configured ? (
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-400">
          <li>
            In Telegram, open <span className="text-slate-200">@BotFather</span>
            , send <Mono>/newbot</Mono> and copy the token it gives you.
          </li>
          <li>
            Put it in <Mono>.env</Mono> as <Mono>TELEGRAM_BOT_TOKEN=…</Mono>{" "}
            (never paste it anywhere else) and restart AgentOS.
          </li>
          <li>Come back here for your one-time link code.</li>
        </ol>
      ) : p.linked ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
          <span>
            📱 Your phone is linked. Waiting results and actions arrive there
            with Approve / Deny buttons.
          </span>
          <Button
            disabled={busy}
            onClick={() =>
              void run(() => post("/phone/test"), "Test message sent")
            }
          >
            Send a test
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={async () => {
              await run(() => post("/phone/unlink"), "Phone unlinked");
              await phone.reload();
            }}
          >
            Unlink
          </Button>
        </div>
      ) : (
        <p className="text-sm text-slate-300">
          Send <Mono>/link {p.link_code}</Mono> to your bot in Telegram. The
          code works once; only that chat can approve afterwards.
        </p>
      )}
      <ErrorBox error={error} />
    </PxPanel>
  );
}

function Sticker({
  children,
  className,
  style,
  bounds,
  still,
  label,
}: {
  children: ReactNode;
  className?: string;
  style: CSSProperties;
  bounds: RefObject<HTMLElement | null>;
  still: boolean;
  label: string;
}) {
  return (
    <motion.div
      className={`px-sticker ${className ?? ""}`}
      style={style}
      drag={!still}
      dragConstraints={bounds}
      dragElastic={0.2}
      whileDrag={{ scale: 1.12, rotate: 0 }}
      whileHover={still ? undefined : { scale: 1.06 }}
      initial={still ? false : { scale: 0, rotate: -30 }}
      animate={{ scale: 1, rotate: Number(style.rotate ?? 0) }}
      transition={{ type: "spring", stiffness: 260, damping: 14, delay: 0.6 }}
      role="img"
      aria-label={label}
    >
      {children}
    </motion.div>
  );
}

function Hero() {
  const deck = useDeck();
  const { lite } = usePerf();
  const stage = useRef<HTMLElement>(null);
  const n = deck.health.length;
  const ready = deck.health.filter((h) => h.status === "ready").length;
  const lines = ["Problem", "with", "plugins?"];
  // Each line starts once the one before it has finished typing.
  const at = (i: number) =>
    300 + lines.slice(0, i).reduce((t, l) => t + l.length * 70 + 120, 0);
  return (
    <section ref={stage} className="px-hero">
      <Tape
        text="WARNING! KEYS NEVER LEAVE THIS COMPUTER!"
        className="px-tape"
      />
      <ul className="px-nav">
        {[
          ["Providers", "px-providers"],
          ["Phone", "px-phone"],
          ["Sites", "px-sites"],
          ["Calls", "px-calls"],
        ].map(([label, id]) => (
          <li key={id}>
            <button type="button" onClick={() => jump(id)}>
              {label}
            </button>
          </li>
        ))}
      </ul>
      <p className="px-note">
        [ {n} providers · {ready} ready ] offline by default, live only when you
        add the keys.
      </p>
      <div className="px-orb" aria-hidden />
      <div className="px-fig">
        <Hoodie />
      </div>
      <Sticker
        bounds={stage}
        still={lite}
        label="Agent sticker"
        style={{
          left: "7%",
          top: "22%",
          width: "clamp(3.6rem, 7vw, 5.4rem)",
          rotate: "-14deg",
        }}
      >
        <RobotSticker />
      </Sticker>
      <Sticker
        bounds={stage}
        still={lite}
        label="Keys stay home sticker"
        style={{
          right: "3%",
          bottom: "4%",
          width: "clamp(6.5rem, 12vw, 9rem)",
          rotate: "-10deg",
        }}
      >
        <OvalSticker text="KEYS STAY HOME" />
      </Sticker>
      <h1 className="px-head-line">
        <span>
          <PixelText text="PROBLEM" delay={at(0)} speed={70} still={lite} />
        </span>
        <span>
          <PixelText text="WITH" delay={at(1)} speed={70} still={lite} />
          <span className="px-inline-sticker" aria-hidden>
            <FlowerSticker />
          </span>
          <span className="px-inline-sticker" aria-hidden>
            <BadgeSticker />
          </span>
        </span>
        <span>
          <PixelText
            text="PLUGINS?"
            delay={at(2)}
            speed={70}
            caret
            still={lite}
          />
        </span>
      </h1>
    </section>
  );
}

function ProviderCard({ index }: { index: number }) {
  const deck = useDeck();
  const { lite } = usePerf();
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.35 });
  const h = deck.health[index];
  const name = h.provider.replaceAll("_", " ");
  const status = h.status.replaceAll("_", " ");
  const [tape, ink] = TAPE[h.status] ?? ["#2440ff", "#a6f04a"];
  const tilt = ((index * 37) % 5) - 2;
  const base = (index % 3) * 140;
  const term = `> mode: ${h.mode}`;
  return (
    <motion.div
      ref={ref}
      initial={lite ? false : { opacity: 0, y: 60, rotate: tilt * 4 }}
      whileInView={{ opacity: 1, y: 0, rotate: tilt * 0.6 }}
      viewport={{ once: true, amount: 0.25 }}
      transition={{
        type: "spring",
        stiffness: 120,
        damping: 13,
        delay: (index % 3) * 0.09,
      }}
    >
      <div className="px-float" style={{ animationDelay: `${-index * 0.9}s` }}>
        <article className="px-card">
          <Tape
            text={`${status.toUpperCase()} ★`}
            className="px-ribbon"
            style={{
              ["--tape" as string]: tape,
              ["--tape-ink" as string]: ink,
            }}
          />
          <span className="px-idx">[ {pad(index + 1)} ]</span>
          <h3 className="px-card-title">
            <PixelText
              text={name}
              px={3.2}
              start={seen}
              delay={base}
              speed={45}
              still={lite}
            />
          </h3>
          <Typed
            className="px-term"
            text={term}
            start={seen}
            delay={base + name.length * 45 + 150}
            still={lite}
          />
          <motion.p
            initial={lite ? false : { opacity: 0 }}
            animate={seen ? { opacity: 1 } : undefined}
            transition={{
              delay: (base + name.length * 45 + term.length * 28 + 300) / 1000,
            }}
          >
            <span
              className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle"
              style={{ background: STATUS_COLOR[h.status] ?? "#94a3b8" }}
            />
            {h.detail}
          </motion.p>
          {h.credentials.length > 0 && (
            <div className="px-keys">
              {h.credentials.map((c, i) => (
                <motion.span
                  key={c}
                  className="px-key"
                  initial={lite ? false : { scale: 0, rotate: -20 }}
                  animate={
                    seen ? { scale: 1, rotate: ((i * 13) % 9) - 4 } : undefined
                  }
                  transition={{
                    type: "spring",
                    stiffness: 320,
                    damping: 12,
                    delay:
                      (base +
                        name.length * 45 +
                        term.length * 28 +
                        450 +
                        i * 110) /
                      1000,
                  }}
                >
                  {c}
                </motion.span>
              ))}
            </div>
          )}
        </article>
      </div>
    </motion.div>
  );
}

export default function Integrations() {
  const deck = useDeck();
  const { lite } = usePerf();
  const events = useApi(() => api.integrationEvents(), [], 10_000);
  return (
    <div className="px-screen theme-dark" data-still={lite || undefined}>
      <Hero />
      <div className="px-body">
        <div id="px-providers" className="scroll-mt-24">
          <SectionHead title="THE LINE-UP">
            <p>
              Modes come from environment variables (offline by default). Only
              the variable <em>names</em> are shown here; secret values never
              reach the browser.
            </p>
          </SectionHead>
          <div className="px-grid">
            {deck.health.map((h, i) => (
              <ProviderCard key={h.provider} index={i} />
            ))}
          </div>
        </div>
        <div id="px-phone" className="scroll-mt-24">
          <PhoneLink />
        </div>
        <div id="px-sites" className="scroll-mt-24">
          <SitePicker />
        </div>
        <div id="px-calls" className="scroll-mt-24">
          <PxPanel title="Latest provider calls">
            <ErrorBox error={events.error} />
            {events.data?.length === 0 && (
              <p className="font-mono text-sm text-slate-400">
                No provider calls recorded yet.
              </p>
            )}
            {events.data && events.data.length > 0 && (
              <div className="overflow-auto">
                <table className="px-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Provider</th>
                      <th>Operation</th>
                      <th>Mode</th>
                      <th>Source</th>
                      <th>Outcome</th>
                      <th className="text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.data.map((e, i) => (
                      <tr key={i}>
                        <td>{timeAgo(e.timestamp)}</td>
                        <td>{e.provider}</td>
                        <td>{e.operation}</td>
                        <td>{e.mode}</td>
                        <td>{SOURCE_LABEL[e.source] ?? e.source}</td>
                        <td
                          style={{
                            color: e.outcome === "ok" ? "#a6f04a" : "#ff6b6b",
                          }}
                        >
                          {e.outcome}
                          {e.error_category ? ` (${e.error_category})` : ""}
                        </td>
                        <td className="text-right">{e.latency_ms} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PxPanel>
        </div>
      </div>
    </div>
  );
}
