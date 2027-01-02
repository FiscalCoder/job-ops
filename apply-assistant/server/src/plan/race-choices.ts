/** "East Asian", "Of other Asian descent (not Indian)": one part of a wider group. */
const PART_OF_ASIAN = /\b(east|eastern|south|southern|southeast|southeastern|central|west|western|north|other)[\s-]+asian\b|\bnot indian\b/i;
const NOT_HISPANIC = /\(not hispanic[^)]*\)/i;
const words = (text: string) => text.toLowerCase().replace(/[^a-z]+/g, " ").trim();

/**
 * The choices a saved race may take by its words alone. A plain "Asian" took "East Asian" and "Of
 * other Asian descent (not Indian)": where a list asks for more than that, no choice is left, and
 * Claude picks one from everything you've saved. Any other answer keeps every choice.
 */
export function raceChoices<T>(choices: readonly T[], wanted: string, labelOf: (choice: T) => string): readonly T[] {
  if (words(wanted) !== "asian") return choices;
  const fits = choices.filter((c) => /\basian\b/i.test(labelOf(c)) && !PART_OF_ASIAN.test(labelOf(c)));
  const whole = fits.filter((c) => words(labelOf(c).replace(NOT_HISPANIC, "")) === "asian");
  if (whole.length) return whole;
  return fits.length === 1 ? fits : [];
}
