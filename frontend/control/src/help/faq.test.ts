import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_FAQS, FAQ, faqMarkdown } from "./faq";

const DOC = resolve(__dirname, "../../../../docs/faq.md");

describe("FAQ", () => {
  it("has unique ids and non-empty answers", () => {
    const ids = ALL_FAQS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(FAQ.map((g) => g.id)).size).toBe(FAQ.length);
    for (const f of ALL_FAQS) {
      expect(f.q.endsWith("?")).toBe(true);
      expect(f.a.length).toBeGreaterThan(0);
    }
  });

  it("docs/faq.md matches the in-app FAQ", () => {
    if (process.env.FAQ_WRITE) writeFileSync(DOC, faqMarkdown(), "utf8");
    expect(readFileSync(DOC, "utf8").replace(/\r\n/g, "\n")).toBe(faqMarkdown());
  });
});
