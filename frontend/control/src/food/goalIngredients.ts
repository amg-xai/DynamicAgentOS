// Ingredients you say you have in a typed goal ("I have 4 eggs, 2 tomatoes and some palak"), matched on
// the Chef's catalogue names and local aliases, so the Food form starts from what you said
// instead of sample values. Quantities written just before a name are kept ("200 g paneer").
// Each item is returned under its catalogue name, which the pantry parser always understands.

export interface CatalogueIngredient {
  display: string;
  aliases: string[];
}

const UNIT = "kgs?|g|gms?|grams?|l|ml|litres?|liters?|pcs?|pieces?";
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Only what you say you HAVE is your pantry: "I have 4 eggs", "cook with paneer", "using rice".
// A dish you want ("paneer butter masala for 2", "order milk") names things to buy, not to skip.
const HAVE = /\b(?:i have|i've got|i got|we have|have got|got some|with|using|left ?over|leftover)\b([^.?!;]*)/g;
const WANT =
  /\b(?:make|cook|prepare|want|order|buy|get|need|recipe|tonight|dinner|lunch|breakfast|for \d+|for (?:two|three|four|me|us)|masala|curry|pulao|biryani|paratha|bhurji|tadka|fried rice|khichdi|dosa|poha|upma|omelette|chawal)\b/;

/** The part of a goal that lists what you have, or the whole goal if it is just a list. */
function pantryText(goal: string): string {
  const text = goal.toLowerCase();
  const have = [...text.matchAll(HAVE)].map((m) => m[1]).join(" , ");
  if (have.trim()) return have;
  return WANT.test(text) ? "" : text;
}

export function ingredientsFromGoal(goal: string, catalogue: CatalogueIngredient[]): string[] {
  const text = pantryText(goal);
  if (!text.trim()) return [];
  // Longest names first, so "spring onion" claims its words before "onion" can.
  const terms = catalogue
    .flatMap((item) => [item.display, ...item.aliases].map((term) => ({ item, term: term.toLowerCase() })))
    .filter(({ term }) => term.length >= 2)
    .sort((a, b) => b.term.length - a.term.length);
  const claimed: [number, number][] = [];
  const found = new Map<CatalogueIngredient, { at: number; text: string }>();
  for (const { item, term } of terms) {
    if (found.has(item)) continue;
    const pattern = new RegExp(`(?:(\\d+(?:\\.\\d+)?)\\s*(${UNIT})?\\s+)?(?<![a-z])${escape(term)}(?:e?s)?(?![a-z])`, "g");
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      const nameStart = start + match[0].lastIndexOf(term); // the name itself, without quantity
      if (claimed.some(([a, b]) => nameStart < b && end > a)) continue;
      claimed.push([start, end]);
      const quantity = match[1] ? `${match[1]}${match[2] ? ` ${match[2]}` : ""} ` : "";
      found.set(item, { at: start, text: `${quantity}${item.display}` });
      break;
    }
  }
  return [...found.values()].sort((a, b) => a.at - b.at).map((f) => f.text);
}
