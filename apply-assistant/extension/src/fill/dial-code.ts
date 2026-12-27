/**
 * A phone box that keeps its country's dial code ("+91 ") never reads empty: when its number is
 * gone it shows that code alone. A phone widget's own country list, picked after the number was
 * typed (a field that failed, tried again once Claude's read came back), resets the box to the
 * code, and the page was sent without a number. True when the box shows only a dial code while
 * what was filled in it had a number besides (six digits or more past the code).
 */
export function onlyDialCode(shown: string, filled: string | readonly string[] | null): boolean {
  if (typeof filled !== "string" || !/^\(?\+\d{1,4}\)?[\s-]*$/.test(shown.trim())) return false;
  const digits = (s: string) => s.replace(/\D/g, "").length;
  return digits(filled) >= digits(shown) + 6;
}
