// Display headline whose characters rise into place, staggered, when it scrolls into view.
// Screen readers get the whole text once (a visually hidden copy; the letters are hidden from
// them), whole words never break across lines, and reduced motion or lite mode shows it at once.
import { motion, useReducedMotion } from "motion/react";
import { usePerf } from "@/lib/perf";

export default function KineticText({ text, className = "", delay = 0, stagger = 0.022 }: { text: string; className?: string; delay?: number; stagger?: number }) {
  const reduce = useReducedMotion();
  const { lite } = usePerf();
  if (reduce || lite) return <span className={className}>{text}</span>;
  let i = 0;
  return (
    <span className={`[perspective:600px] ${className}`}>
      <span className="sr-only">{text}</span>
      {text.split(/(\s+)/).map((part, w) =>
        /^\s+$/.test(part) ? (
          " "
        ) : (
          <span key={w} aria-hidden="true" className="inline-block whitespace-nowrap">
            {[...part].map((ch) => {
              const n = i++;
              return (
                <motion.span
                  key={n}
                  className="inline-block origin-bottom"
                  initial={{ opacity: 0, y: "0.55em", rotateX: -70, filter: "blur(8px)" }}
                  whileInView={{ opacity: 1, y: 0, rotateX: 0, filter: "blur(0px)" }}
                  viewport={{ once: true, amount: 0.3 }}
                  transition={{ duration: 0.8, delay: delay + n * stagger, ease: [0.2, 0.8, 0.2, 1] }}
                >
                  {ch}
                </motion.span>
              );
            })}
          </span>
        ),
      )}
    </span>
  );
}
