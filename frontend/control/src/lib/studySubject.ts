// The subject a typed study goal names ("plan my Deep learning study for a week", "DL exam in
// 20 days"), so a study plan starts from what you asked for instead of a sample subject.
// Returns "" when the goal names none: the form then asks you to name it.

const NOT_A_SUBJECT = /^(?:a|an|the|my|our|this|that|next|everything|all|it|week|weeks|month|day|days|exam|exams|study|studies|revision|plan|syllabus|for|\d.*)$/i;
// "my study partner", "study group", "study schedule": study used as a noun, not a subject.
const STUDY_NOUN = /^(?:partner|partners|buddy|buddies|group|groups|mate|mates|session|sessions|schedule|timetable|plan|plans|time|room|material|materials|notes|calendar|reminders?|break|breaks|hours?)$/i;

const PATTERNS: RegExp[] = [
  // "plan my Deep learning study", "plan the DBMS revision"
  /\bplan\s+(?:my|the|our)?\s*(.+?)\s+(?:study|studies|studying|revision|exams?|preparation|prep)\b/i,
  // "study / revise / prepare for Deep learning ..."
  /\b(?:study|studying|revise|revising|learn|learning|prepare\s+for|preparing\s+for|prep\s+for)\s+(?:for\s+)?(?:my\s+|the\s+)?(.+?)(?=\s+(?:exam|exams|for|in|by|this|next|over|before|within|syllabus|until|from)\b|[,.;:!?]|$)/i,
  // "DL exam in 20 days", "Operating Systems exam"
  /(?:^|[\s,;:])([A-Za-z][\w&+.-]*(?:\s+[A-Za-z][\w&+.-]*){0,3})\s+exams?\b/i,
  // "exam for / on Deep learning"
  /\bexams?\s+(?:for|on|of)\s+(.+?)(?=\s+(?:in|on|after|by|next)\b|[,.;:!?]|$)/i,
];

export function subjectFromGoal(goal: string): string {
  for (const pattern of PATTERNS) {
    const match = goal.match(pattern);
    if (!match) continue;
    // Drop leading filler ("my", "the", "an") the pattern let through.
    const words = match[1].trim().split(/\s+/).filter((w, i, all) => !(i < all.length - 1 && /^(?:my|the|our|a|an|for)$/i.test(w)));
    const name = words.join(" ").replace(/[^\w&+.\- ]/g, "").trim();
    if (!name || name.length > 40 || words.length > 4 || words.every((w) => NOT_A_SUBJECT.test(w)) || STUDY_NOUN.test(words[0])) continue;
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return "";
}
