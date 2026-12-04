// Details a typed goal already states, so a role's form starts from them instead of samples:
// "biryani for 6 under 800 from zepto", "manali 5 days for 4 budget 25k next weekend".
// Each reader returns null when the goal does not say, and the form keeps its own default.

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6,
};
const COUNT = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")})`;
const count = (word: string) => NUMBER_WORDS[word.toLowerCase()] ?? Number(word);

/** Money in rupees: "under 2000", "budget 25k", "₹1.5 lakh", "within rs 800". */
export function budgetFromGoal(goal: string): number | null {
  const m = goal.match(
    /(?:under|below|within|less than|up ?to|budget(?: of| is)?|max(?:imum)?|around|₹|rs\.?|inr)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakh|lac|l)?\b/i,
  );
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  const unit = (m[2] ?? "").toLowerCase();
  const value = unit === "k" || unit === "thousand" ? base * 1000 : unit && unit.startsWith("l") ? base * 100_000 : base;
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/** How many people: "for 4", "for 6 people", "2 logo ke liye", "family of 5", "serves 3". */
export function peopleFromGoal(goal: string): number | null {
  const patterns = [
    new RegExp(`\\b(?:for|serves?|feed)\\s+${COUNT}(?!\\s*(?:day|days|night|nights|week|weeks|hour|hours|hrs?|min|mins|minutes|k\\b|\\d))\\b`, "i"),
    new RegExp(`\\b${COUNT}\\s+(?:people|persons|pax|log|logo|logon|guests|adults|friends|of us)\\b`, "i"),
    new RegExp(`\\bfamily of\\s+${COUNT}\\b`, "i"),
  ];
  for (const p of patterns) {
    const m = goal.match(p);
    if (m) {
      const n = count(m[1]);
      if (n >= 1 && n <= 30) return n;
    }
  }
  if (/\b(?:couple|honeymoon|me and my (?:wife|husband|partner|gf|bf))\b/i.test(goal)) return 2;
  return null;
}

/** Trip length in days: "5 days", "3-day", "2 nights" (= 3 days), "weekend" (= 2). */
export function daysFromGoal(goal: string): number | null {
  const d = goal.match(/\b(\d{1,2})[\s-]?(?:days?|d)\b/i);
  if (d) return Math.min(30, Math.max(1, Number(d[1])));
  const n = goal.match(/\b(\d{1,2})[\s-]?nights?\b/i);
  if (n) return Math.min(30, Number(n[1]) + 1);
  if (/\bweekend\b/i.test(goal)) return 2;
  if (/\b(?:a|one) week\b/i.test(goal)) return 7;
  return null;
}

/** A store named in the goal, as one of the given site ids ("from zepto", "on Blinkit"). */
export function storeFromGoal(goal: string, sites: { id: string; name: string }[]): string | null {
  const text = goal.toLowerCase();
  const alias: Record<string, string> = { instamart: "instamart", swiggy: "instamart", "big basket": "bigbasket", amazon: "amazon_in" };
  for (const site of sites) {
    const names = [site.id, site.name.toLowerCase(), ...Object.entries(alias).filter(([, id]) => id === site.id).map(([word]) => word)];
    if (names.some((n) => n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text))) return site.id;
  }
  return null;
}

/** Diet from the dish or the words: chicken/egg/fish → non veg; "vegan", "jain". */
export function dietFromGoal(goal: string): "veg" | "vegan" | "jain" | "non_veg" | null {
  const text = goal.toLowerCase();
  if (/\bvegan\b/.test(text)) return "vegan";
  if (/\bjain\b/.test(text)) return "jain";
  if (/\b(?:non[ -]?veg|chicken|mutton|fish|prawns?|eggs?|anda|keema|lamb|meat|omelette)\b/.test(text)) return "non_veg";
  if (/\b(?:veg|vegetarian|paneer)\b/.test(text)) return "veg";
  return null;
}

const TRIP_STOP = /\s+(?:for|under|below|with|next|this|on|from|by|in|budget|within|during|around|trip|tour|vacation|holiday|getaway|honeymoon|itinerary|\d)\b.*$/i;

/** Where to: "trip to Goa", "honeymoon in Kerala", "manali 5 days", "2 days in delhi". */
export function destinationFromGoal(goal: string): string | null {
  const m = goal.match(/\b(?:to|in|at|visit|visiting|explore|near)\s+([A-Za-z][A-Za-z .'-]{1,40})/);
  const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  const skip = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|the|my|a|an|summer|winter|monsoon|budget|family|days?|nights?|weeks?)$/i;
  if (m) {
    const place = m[1].replace(TRIP_STOP, "").trim();
    if (place && !skip.test(place.split(/\s+/)[0])) return cap(place);
  }
  // "manali 5 days", "goa trip": a leading place name before the trip words.
  const lead = goal.match(/^\s*(?:plan(?: a| my)?\s+)?([A-Za-z][A-Za-z ]{1,30}?)\s+(?:\d{1,2}[\s-]?(?:days?|nights?)|trip|tour|vacation|getaway|holiday)\b/i);
  if (lead && !/^(?:a|my|the|weekend|family|road|day|short|long|\d)/i.test(lead[1])) return cap(lead[1].trim());
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** When a trip starts: "tomorrow", "next weekend" (Saturday), "next week" (Monday), "in january". */
export function startFromGoal(goal: string, today = new Date()): string | null {
  const text = goal.toLowerCase();
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const plus = (n: number) => ymd(new Date(day.getTime() + n * 86_400_000));
  if (/\btomorrow\b/.test(text)) return plus(1);
  if (/\b(?:next |this )?weekend\b/.test(text)) {
    const toSat = (6 - day.getDay() + 7) % 7 || 7;
    return plus(/\bnext weekend\b/.test(text) && toSat < 3 ? toSat + 7 : toSat);
  }
  if (/\bnext week\b/.test(text)) return plus(((8 - day.getDay()) % 7) || 7);
  const month = text.match(/\b(?:in|during|this|next)\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  if (month) {
    const m = MONTHS.indexOf(month[1]);
    const year = m < day.getMonth() || (m === day.getMonth() && day.getDate() > 1) ? day.getFullYear() + 1 : day.getFullYear();
    return m === day.getMonth() ? plus(7) : ymd(new Date(year, m, 1));
  }
  return null;
}
