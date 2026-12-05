// Kept apart from latex.ts so the board's young-hand reading (`youngHand.ts`) can use it without the engine.

/**
 * A read's spacing commands as the space they are: `\,`, `\:`, `\;`, `\!`, `\ ` (a reader puts them
 * round signs and between a number's groups as it likes — the same ink came back `= 47` and `\,=\, 47`).
 * A thin space between digit groups (`1\,000`, three digits after it) is a thousands separator and
 * goes; anywhere else it is a space. A leading `\,` before an answer's `=` made the line an equation
 * with nothing on its left, and a right answer a mismatch.
 */
export function withoutThinSpaces(latex: string): string {
  // (never the second backslash of a row break, `\\ `)
  if (!/(?<!\\)\\[,:;! ]/.test(latex)) return latex;
  return latex.replace(/(\d)(?<!\\)\\[,:;]\s*(?=\d{3}(?!\d))/g, "$1").replace(/(?<!\\)\\[,:;! ]/g, " ");
}

/** `\frac36` (LaTeX's shorthand for one-digit parts) as `\frac{3}{6}`, which every rule here reads. */
export function withBracedFractions(latex: string): string {
  return latex.includes("frac") ? latex.replace(/\\([dt]?frac)\s*(\d)\s*(\d)/g, "\\$1{$2}{$3}") : latex;
}

/** A reader's LaTeX in the one spelling the rules read: `withoutThinSpaces`, `withBracedFractions`. */
export function tidyReaderLatex(latex: string): string {
  return withBracedFractions(withoutThinSpaces(latex));
}
