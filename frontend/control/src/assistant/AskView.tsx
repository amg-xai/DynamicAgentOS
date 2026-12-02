// The full "Ask AgentOS" view on the Help screen: a large 3D avatar beside the conversation.
import { useEffect, useLayoutEffect, useRef } from "react";
import gsap from "gsap";
import { Avatar, STATE_LABEL } from "./Avatar";
import { Composer, Thread } from "./Chat";
import { statusLine } from "./Panel";
import { useAssistant } from "./store";

export default function AskView() {
  const a = useAssistant();
  const stage = useRef<HTMLDivElement>(null);
  const { greet } = a;
  useEffect(() => greet(), [greet]); // greeting, status and suggestions
  useLayoutEffect(() => {
    if (stage.current) gsap.fromTo(stage.current, { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out" });
  }, []);
  const line = statusLine(a.status);
  return (
    <div ref={stage} className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="relative min-h-[300px] overflow-hidden rounded-3xl bg-[#060c0a] ring-1 ring-white/10 lg:min-h-[560px]">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_45%,#34f5a026,transparent_62%)]" />
        <Avatar state={a.avatar} className="absolute inset-0" size={180} model={a.status?.avatar} creditClass="bottom-12 text-center" />
        <div className="absolute inset-x-0 top-4 text-center font-mono text-xs uppercase tracking-[0.3em] text-[#34f5a0]">{STATE_LABEL[a.avatar]}</div>
        <p className="absolute inset-x-4 bottom-4 rounded-full bg-white/10 px-3 py-1 text-center text-xs text-white/80">{line.text}</p>
      </div>
      <div className="glass flex min-h-[460px] flex-col rounded-3xl lg:h-[560px]">
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-300">Ask AgentOS</h2>
          <span className="text-xs text-slate-500">Answers come from AgentOS's own docs, with sources.</span>
          <button type="button" onClick={a.reset} className="ml-auto text-xs text-slate-400 hover:text-cyan">
            New conversation
          </button>
        </div>
        <Thread className="min-h-0 flex-1 px-4 py-4" />
        <div className="border-t border-white/10 p-4">
          <Composer autoFocus />
        </div>
      </div>
    </div>
  );
}
