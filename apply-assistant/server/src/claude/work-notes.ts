/** Your own notes on each job ("profile.work_notes"): the parts that fit one question. */

export const WORK_NOTES_KEY = "profile.work_notes";
const MAX_CHARS = 14_000;
const COMMON = new Set(
  "about after also answer been before between come could describe does each explain from have into like more most only other over role some such team than that their them then there these they this those time used using want were what when where which while will with work worked would your".split(" "),
);

const words = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[a-z][a-z0-9+#-]{3,}/g) ?? []).filter((w) => !COMMON.has(w)));

/** The notes' sections that share the most words with the question, in their own order. */
export function relevantNotes(notes: string, question: string): string {
  // Each section keeps the heading of the job it's under.
  let job = "";
  const sections = notes
    .split(/^(?=#{1,2} )/m)
    .map((text) => {
      const own = text.startsWith("# ");
      if (own) job = text.split("\n", 1)[0] ?? "";
      return own || !job ? text.trim() : `${job}\n${text.trim()}`;
    })
    .filter(Boolean);
  const asked = words(question);
  const ranked = sections
    .map((text, at) => {
      const has = words(text);
      return { text, at, score: [...asked].filter((w) => has.has(w)).length };
    })
    .sort((a, b) => b.score - a.score || a.at - b.at);
  let room = MAX_CHARS;
  const kept = ranked.filter(({ text }) => {
    if (text.length > room) return false;
    room -= text.length;
    return true;
  });
  return kept.sort((a, b) => a.at - b.at).map((s) => s.text).join("\n\n");
}
