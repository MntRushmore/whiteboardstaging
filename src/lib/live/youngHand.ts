/**
 * A young student's handwriting, as the recognizer reads it. Pure (no DOM, no tldraw, no store):
 * `liveLoop.ts` puts every read of a student's line through `readYoungHand` before it is judged.
 *
 * A child's `=` is two wobbly bars, often curved, often far apart, sometimes traced twice. Mathpix
 * reads that as almost anything but `=`: `\asymp` (a smile over a frown), `\approx` (two wavy bars),
 * `\sim` (one), `\smile` / `\frown` / `\cup` / `\cap` / `v` / `\wedge` (one curved bar), `\equiv`
 * (three), `\simeq`, `\cong`. Real reads of synthetic child-like ink, 2026-10-08:
 *
 *     two wavy bars        `\approx`       a wavy `=` then 7    `\approx 7`
 *     smile over frown     `\asymp`        one wavy bar         `\sim`
 *     a sagging bar        `\cup`          a bulging bar        `\cap`
 *     a small smile        `v`             a small frown        `\wedge`
 *     `= 9` and her tick   `=9 \vee`       `= 7` and her tick   `=7 \checkmark`
 *
 * On a real board (2026-10-06) a dot and a smiling bar came back `\smile`, shown as raw LaTeX on
 * the board, the answer beside it never judged. So, as a teacher reads a child's page:
 *
 *  - `\smile` / `\frown` (and their small forms) are never school maths: always `=`;
 *  - a relation look-alike (`\asymp`, `\approx`, `\sim` …), or two bars read stacked
 *    (`\underset{\smile}{\frown}`, `\frac{-}{-}`), ALONE on a line is an `=` waiting for its answer
 *    (`isLoneRelation`) — in arithmetic (a problem with no letters: `arithmetic`) a lone curved bar
 *    (`\cup`, `v` …) or minus too;
 *  - in arithmetic, a look-alike that starts the line (`\approx 7`, the answer to the sum beside it)
 *    or stands between two sides (`4 + 3 \asymp 7`) is `=`, and a tick she drew after her answer
 *    (`\checkmark`, `\vee`, `v`, an empty `\sqrt{}`) is no part of it;
 *  - anywhere else, only a look-alike the engine cannot read at all, between two sides of nothing
 *    but numbers, is `=`. Never `\approx`, which the engine judges as written, with a tolerance
 *    (`48 + 31 \approx 80` is right): with letters about, or decimals rounded off in algebra and
 *    precalculus (`x \approx 2.41`), an `\approx` is meant, and stays.
 */

import type { InkStroke, LiveEngine, Rect } from "./contracts";
import { tidyReaderLatex } from "./engine/spacing";
import { isDotStroke, isLevelBar, strokeLength } from "./strokeClusters";

export interface YoungReadContext {
  /**
   * The problem the line is part of has no letters — a sum, a product (`LiveLoop.arithmeticProblem`):
   * its answer is a number, and the student may be young enough to write just that.
   */
  arithmetic: boolean;
  /**
   * The signs the line starts with as its INK has them (`leadingSigns`: `=`, `-`, `=-`), when it is
   * known. In arithmetic the ink has the last word on an answer's signs: Mathpix read a wobbly `=`
   * (a wave and a bar) as one minus, `-54` for `= 54`, and the right answer was ringed.
   */
  signs?: string | null;
  /**
   * In arithmetic, is this read the problem's right answer? (the caller's engine: `problem = read`
   * holds). A read a child's glyph made nonsense of (`9,08` for 9108, her tick read into it, `-4
   * \quad-`) is taken as the one number it can only be — and only when that number is right
   * (`misreadVariants`): a nonsense read never becomes a wrong answer, so never a ring.
   */
  rightAnswer?: (latex: string) => boolean;
  /**
   * A mixed number is in play (`mixedNumberInPlay`): the problem shows one, its answer is naturally
   * written as one, or her lines above use them. Only then is a fraction whose top runs on (`43/4`)
   * taken as a mixed number squashed (`4\frac{3}{4}`): elsewhere it may be a wrong improper fraction
   * (her whole and top run together), and a tick on wrong work is worse than a "?".
   */
  mixed?: boolean;
}

/** a mixed number as written: a whole, then a fraction (`2\frac{1}{3}`, `2 1/3`) */
const MIXED_NUMBER_RE = /(?<![\d.])\d+\s*\\[dt]?frac\s*\{|(?<![\d./])\d+\s+\d+\s*\/\s*\d+/;

/**
 * Is a mixed number in play for a line (`YoungReadContext.mixed`)? The problem shows one; or it is
 * naturally answered by one (a lone improper fraction to write another way, `\frac{19}{4}`, or a whole
 * number divided by a whole number that does not go, `19 \div 4`); or her lines above use one.
 */
export function mixedNumberInPlay(problem: readonly string[], above: readonly string[] = []): boolean {
  if ([...problem, ...above].some((l) => MIXED_NUMBER_RE.test(l))) return true;
  if (problem.length !== 1) return false;
  const p = problem[0].replace(/^\s*=\s*|\s*=\s*$/g, "").trim();
  const lone = /^\\[dt]?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}$|^(\d+)\s*\/\s*(\d+)$/.exec(p);
  const divided = /^(\d+)\s*(?:\\div|÷)\s*(\d+)$/.exec(p);
  const m = lone ?? divided;
  if (!m) return false;
  const [top, bottom] = lone ? [Number(lone[1] ?? lone[3]), Number(lone[2] ?? lone[4])] : [Number(divided![1]), Number(divided![2])];
  return bottom > 0 && top > bottom && top % bottom !== 0;
}

const commands = (names: readonly string[]) => names.map((n) => `\\\\${n}(?![a-zA-Z])`).join("|");

/** never maths at school: a bar drawn curved */
const CURVED = commands(["smile", "frown", "smallsmile", "smallfrown"]);
/** relations a wobbly `=` is read as, the engine cannot read */
const UNREADABLE = `${commands(["asymp", "sim", "simeq", "cong", "equiv", "eqsim", "backsim", "thicksim", "thickapprox", "approxeq", "doteq", "fallingdotseq", "risingdotseq", "bumpeq", "Bumpeq"])}|[≃≅≡∼]`;
/** ...and the one it reads, with a tolerance */
const APPROX = `${commands(["approx"])}|≈`;
/** what one curved bar of an `=` is read as, when it is not a relation: a set sign, a wedge, the letter v */
const BAR = `${commands(["cup", "cap", "vee", "wedge"])}|\\\\mathrm\\s*\\{\\s*v\\s*\\}|v`;

const STRONG = `(?:${CURVED}|${UNREADABLE}|${APPROX}|=|~)`;
const WEAK = `(?:${BAR}|-)`;
const STACK_PART = `(?:${CURVED}|${UNREADABLE}|${APPROX}|${BAR}|=|-)`;
const STACKED_RE = new RegExp(`\\\\(?:stackrel|overset|underset|frac|dfrac|tfrac)\\s*\\{\\s*${STACK_PART}\\s*\\}\\s*\\{\\s*${STACK_PART}\\s*\\}`, "g");
const CURVED_RE = new RegExp(CURVED, "g");
const LONE_STRONG_RE = new RegExp(`^(?:${STRONG}\\s*){1,3}$`);
const LONE_ANY_RE = new RegExp(`^(?:(?:${STRONG}|${WEAK})\\s*){1,3}$`);
/** the start of an answer: one or two look-alikes before a number, or its minus (never a minus alone: that is `-7`) */
const LEADING_RE = new RegExp(`^(?:(?:${UNREADABLE}|${APPROX}|${BAR})\\s*){1,2}(?=-?\\s*(?:\\d|\\.\\d|\\\\frac))`);
/** an answer as read: its signs (`=`, `-`, in any number and order), then a number without one */
const SIGNED_ANSWER_RE = /^((?:\s*[=-])*)\s*(\d+(?:\.\d+)?|\\frac\s*\{\s*\d+\s*\}\s*\{\s*\d+\s*\})$/;
/** between two sides: after a number (or a bracket closing) and before one */
const between = (look: string) => new RegExp(`(?<=[\\d)}])\\s*(?:${look})\\s*(?=\\d|\\.\\d|[(-]|\\\\(?:frac|left))`, "g");
const MIDDLE_ANY_RE = between(`${UNREADABLE}|${APPROX}`);
const MIDDLE_UNREADABLE_RE = between(UNREADABLE);
/** a tick after the answer: `\checkmark`, `\text{✓}`, `\vee`, `v`, `V`, `\surd`, an empty `\sqrt{}` */
const TRAILING_TICK_RE = /(\d\}?)\s*(?:\\checkmark|\\text\s*\{\s*[✓✔]\s*\}|[✓✔]|\\vee(?![a-zA-Z])|\\surd(?![a-zA-Z])|\\sqrt\s*\{\s*\}|\\mathrm\s*\{\s*[vV]\s*\}|[vV])\s*$/;

/** ...and the ticks no maths could be, anywhere: `\checkmark`, `✓`, an empty `\sqrt{}` (a `√` with no bar over anything) */
const TRAILING_SURE_TICK_RE = /(\d\}?)\s*(?:\\checkmark|\\text\s*\{\s*[✓✔]\s*\}|[✓✔]|\\sqrt\s*\{\s*\})\s*$/;

/**
 * A child's numbers Mathpix took for words (`\text { 767-336 }`, `\text { = } 431`, `\text { 5/6 }`,
 * `\text { 3R3 }`, `\text { -9 }`; real reads of the Training Center's bench, 2026-10-21): text of
 * nothing but digits, signs and brackets — or a remainder's `R` between two numbers — is maths. Words
 * (`\text{apples}`, `\text { O }`) stay.
 */
function mathsOfText(latex: string): string {
  return latex.replace(/\\text\s*\{([^{}]*)\}/g, (m, inner: string) => {
    const t = textAsKidMeant(inner).trim();
    if (/^\d+\s*[Rr]\s*\d+$/.test(t)) return ` ${t} `;
    if (/^[\d\s.,+\-=/()×÷:<>]+$/.test(t) && /[\d=+\-<>]/.test(t)) return ` ${t} `;
    return m;
  });
}

/**
 * Text-mode junk in a read of a child's numbers (real-ink bench, docs/eval/reader-realink.md): Mathpix
 * writes a stroke it cannot place as a CJK or kana character (`\text { の - } 4` for `-4`) or a
 * full-width sign (`－`), and a `1` as a bar (`\text { |5 }` for `15`). A child's maths is never
 * written in those scripts: full-width signs are their ASCII selves, the rest goes, and a bar
 * touching a digit is a `1`. Only used to see whether the text is maths (`mathsOfText`): text that
 * is not stays exactly as it was read.
 */
function textAsKidMeant(inner: string): string {
  return inner
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/g, " ")
    .replace(/\|(?=\s*\d)|(?<=\d\s*)\|/g, "1");
}

/**
 * A number with a letter written a little low after it, read as its subscript (`=7_{x}+2` for
 * `= 7x + 2`): a number has no subscript at school (a base's is digits, `101_{2}`), so the letter
 * is the next factor. A letter's or a word's subscript (`a_{n}`, `\log_{b}`) is left alone.
 */
const NUMBER_SUBSCRIPT_RE = /(?<![A-Za-z\\_^{}\d.])(\d+(?:\.\d+)?)\s*_\s*(?:\{\s*([A-Za-z])\s*\}|([A-Za-z])(?![A-Za-z]))/g;

/**
 * A long-division bracket as Mathpix reads one with its quotient over it: the divisor and its bracket
 * taken for words (`\text { 9) }`, a 9 read `g`), the quotient over the overline read as a fraction's
 * top (`\frac{16}{144}`). Put as the bracket the engine reads (`primaryWork.ts`):
 * `\begin{array}{r} 16 \\ 9)\overline{144} \end{array}`. Nothing else is changed.
 */
const BRACKET_READ_RE = /^\s*(?:\\text\s*\{\s*([0-9gq]{1,3})\s*\)\s*\}|(\d{1,3})\s*\))\s*\\[dt]?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}\s*$/;
function bracketOfRead(latex: string): string {
  const m = BRACKET_READ_RE.exec(latex);
  if (!m) return latex;
  const divisor = (m[1] ?? m[2]).replace(/[gq]/g, "9");
  return `\\begin{array}{r} ${m[3]} \\\\ ${divisor})\\overline{${m[4]}} \\end{array}`;
}

/** Maths with digits and no letters: `18 + 15 - 19`, `6 \times 4`, `\frac{1}{2}` (relations allowed). */
function numbersOnly(latex: string): boolean {
  const bare = latex.replace(/\\(?:frac|dfrac|tfrac|times|div|cdot|left|right|quad|qquad|le|ge|ne|,|;|:|!)(?![a-zA-Z])/g, " ");
  return /\d/.test(bare) && !/[a-zA-Z\\]/.test(bare);
}

const tidy = (s: string) => s.replace(/=(?:\s*=)+/g, "=").replace(/\s+/g, " ").trim();

/** A number as a young student writes an answer: `14`, `-3`, `2.5`, `\frac{3}{4}`, `3/4`, `3\frac{5}{6}`. */
const ANSWER_NUMBER = /^\s*-?\s*(?:\d+(?:\.\d+)?|(?:\d+\s*)?\\frac\s*\{\s*\d+\s*\}\s*\{\s*\d+\s*\}|\d+\s*\/\s*\d+)\s*$/;

/** LaTeX with its spacing, braces and sizing taken out, to compare two writings of one sum. */
const squash = (s: string) => s.replace(/\\(?:left|right)(?![a-zA-Z])|\\[,;:! ]|[{}\s]/g, "").replace(/\\cdot|\\times/g, "×");

/**
 * The answer of a line that writes the END of the problem beside it again, then its answer: `3 = 7`
 * after `4 +` of the tutor's `4 + 3` (she rubbed out its 3 and wrote her own), `+ 3 = 7`, `3 = 17`
 * after `14 + 3`. Its answer as a line of its own (`= 7`), to judge as the answer to the problem;
 * null for anything else — the whole problem again (`4 + 3 = 7` is judged as it is written), a
 * number that is not the problem's last (`13 = 17` after `4 + 3`; `3 = 17` after `4 + 13`).
 */
export function answerAfterRestatedEnd(line: string, problem: string): string | null {
  const at = line.indexOf("=");
  if (at <= 0) return null;
  const left = squash(line.slice(0, at));
  const right = line.slice(at + 1).trim();
  if (!left || !ANSWER_NUMBER.test(right)) return null;
  const p = squash(problem);
  if (left === p || !p.endsWith(left)) return null;
  // the part written again starts a term of the problem: after its operator, or with one
  const before = p.slice(0, p.length - left.length);
  if (!/^[+\-×÷]/.test(left) && !/(?:[+\-×÷/(]|\\div)$/.test(before)) return null;
  return `= ${right}`;
}

/**
 * An answer read as its signs and a number (`-54`, `=3`, `=-10`), its signs as the ink has them
 * (`signs`, `leadingSigns`) when Mathpix read no more signs than the ink has: a wobbly `=` read as a
 * minus (`-54` → `= 54`), a minus it dropped (`=3` → `= -3` when the ink is `=` then `-`), the two
 * swapped (`-=3`). Never a sign taken away that the ink may have had: with more signs read than the
 * ink's bars say (`=-3` for ink of one `=`), the read stands.
 */
function withSignsOfInk(s: string, signs: string | null | undefined): string {
  if (!signs) return s;
  const m = SIGNED_ANSWER_RE.exec(s);
  if (!m) return s;
  const read = m[1].replace(/\s/g, "");
  if (read === signs || read.length > signs.length) return s;
  return signs.startsWith("=") ? `= ${signs.slice(1)}${m[2]}` : `${signs}${m[2]}`;
}

/**
 * The signs a line starts with, as its INK has them — `=`, `-` or `=-` — or null when it starts with
 * no bar, is nothing but bars, or its bars say nothing clear. Its level bars (`isLevelBar`) before its
 * first glyph, left to right: bars one over another (overlapping across a third of the shorter) are
 * one sign — two levels an `=`, one a `-` (a bar traced twice is still one) — and a bar beside them is
 * another. A young hand's `=` is a wave and a bar half over it, `= -` two bars and a third well to
 * their right; Mathpix reads them as it likes (`-54`, `=3`).
 */
export function leadingSigns(strokes: readonly InkStroke[]): string | null {
  const ink = strokes.filter((s) => !isDotStroke(s));
  const glyphs = ink.filter((s) => !isLevelBar(s.bounds));
  if (glyphs.length === 0) return null;
  const lead = glyphs.reduce((m, s) => (s.bounds.x < m.bounds.x ? s : m)).bounds;
  // wholly before the first glyph (touching it at most): a 7's top bar drawn on its own spans the 7
  const bars = ink
    .filter((s) => isLevelBar(s.bounds) && s.bounds.x + s.bounds.w <= lead.x + 0.3 * lead.w)
    .map((s) => s.bounds)
    .sort((a, b) => a.x - b.x);
  if (bars.length === 0) return null;
  const groups: Rect[][] = [];
  for (const b of bars) {
    const g = groups[groups.length - 1];
    const over = g?.some((o) => Math.min(o.x + o.w, b.x + b.w) - Math.max(o.x, b.x) >= Math.min(o.w, b.w) / 3);
    if (g && over) g.push(b);
    else groups.push([b]);
  }
  let signs = "";
  for (const g of groups) {
    // the levels of a group: bars whose heights overlap (within a few px) are one
    let levels = 0;
    let bottom = -Infinity;
    for (const b of [...g].sort((p, q) => p.y - q.y)) {
      if (b.y > bottom + 3) levels += 1;
      bottom = Math.max(bottom, b.y + b.h);
    }
    if (levels > 2) return null;
    signs += levels === 2 ? "=" : "-";
  }
  return signs === "=" || signs === "-" || signs === "=-" ? signs : null;
}

/**
 * The line's ink starts with a minus: its leftmost level bar in the middle of the line's height, no
 * other ink to the left of it at that height (a `5` whose tail curls out under it is fine), no bar
 * over or under it (an `=`), no stroke through it (a `+`), and writing within a glyph's height to its
 * right. The stroke a read that starts with no sign has left out (`readVariants`' `minus`).
 */
export function inkLeadsWithMinus(strokes: readonly InkStroke[]): boolean {
  const ink = strokes.filter((s) => !isDotStroke(s));
  const glyphs = ink.filter((s) => !isLevelBar(s.bounds));
  if (glyphs.length === 0) return false;
  const top = Math.min(...glyphs.map((s) => s.bounds.y));
  const h = Math.max(...glyphs.map((s) => s.bounds.y + s.bounds.h)) - top;
  const bars = ink
    .filter((s) => isLevelBar(s.bounds))
    .filter((s) => {
      const cy = s.bounds.y + s.bounds.h / 2;
      return cy >= top + 0.25 * h && cy <= top + 0.8 * h;
    })
    .sort((p, q) => p.bounds.x - q.bounds.x);
  const bar = bars[0];
  if (!bar) return false;
  const { x, w } = bar.bounds;
  const cy = bar.bounds.y + bar.bounds.h / 2;
  const points = (s: InkStroke) => s.segments.flat();
  const others = ink.filter((s) => s !== bar);
  // nothing further left at its height, nothing through it
  if (others.some((s) => points(s).some((p) => p.x < x + 0.7 * w && Math.abs(p.y - cy) <= 0.2 * h))) return false;
  // no bar over or under it
  if (others.some((s) => isLevelBar(s.bounds) && Math.min(s.bounds.x + s.bounds.w, x + w) - Math.max(s.bounds.x, x) >= Math.min(s.bounds.w, w) / 3)) return false;
  // writing right after it
  const next = Math.min(...glyphs.flatMap((s) => points(s).filter((p) => p.x >= x + 0.5 * w && Math.abs(p.y - cy) <= 0.5 * h).map((p) => p.x)));
  return Number.isFinite(next) && next - (x + w) <= h;
}

/**
 * Nothing but level bars (and taps of the pen): `-`, `=`, `= -` — the signs of an answer, its number
 * still to come. Under one of the chat's problems such a line is not read until the number joins it
 * (`LiveLoop.withoutStrays`): Mathpix reads a lone minus as `\backslash`, and `= -` as `=`.
 */
export function isSignsOnly(strokes: readonly InkStroke[]): boolean {
  let bars = 0;
  for (const s of strokes) {
    if (isDotStroke(s)) continue;
    if (!isLevelBar(s.bounds)) return false;
    bars += 1;
  }
  return bars > 0;
}

/**
 * A read that is a whole number with a bar over it (`\overline{544}`, `= \overline{544}`): in
 * arithmetic, the rule of a stacked sum or product over its answer, read into it. Never after a `)`
 * (a long-division bracket) or a decimal point (a repeating decimal): the whole read is the number.
 */
const OVERLINED_ANSWER_RE = /^(\s*=?\s*-?\s*)\\overline\s*\{\s*(\d+)\s*\}\s*$/;

/** Letters a child's digit is read as (a small or written-over `9` as `G`, a `0` as `O`). */
const LOOKALIKE_DIGITS: Record<string, string> = { G: "9", g: "9", q: "9", O: "0", o: "0", D: "0", l: "1", I: "1", S: "5", s: "5", Z: "2", z: "2", b: "6", B: "8" };

/** A number's commas as thousands separators: `1,500`, `12,345,678` (and no comma at all). */
const THOUSANDS_RE = /^\d{1,3}(?:,\d{3})+$/;

/**
 * What a nonsense read of a young student's answer may have been (`YoungReadContext.rightAnswer`
 * picks one only when it is right):
 *  - a comma between digits that no thousands separator could be (`9,08`): a short `1` (or a tap
 *    of the pen) read as a comma — `9108`, `908`;
 *  - a spaced tail of a stroke or two after the number (`-4 \quad-`, `27 \quad ,`): her own tick
 *    or a stray, read into the answer — the number alone; so is a trailing `=` (`=30=`);
 *  - a letter a digit looks like, alone or in the number (`=\mathbb{G}` for `= 9`, `=b5` for `= 65`);
 *  - a fraction misread (`fractionMisreads`: a mixed number's whole run into it, its bar a rule).
 * Plain numbers only (`ANSWER_NUMBER`); empty when nothing applies.
 */
export function misreadVariants(read: string, mixed = false): string[] {
  const out = new Set<string>();
  const lead = /^\s*=\s*/.exec(read)?.[0] ?? "";
  const body = read.slice(lead.length).trim();
  const number = /^-?\s*[\d,]+$/.exec(body)?.[0];
  if (number && /\d,\d/.test(number) && !THOUSANDS_RE.test(number.replace(/^-\s*/, ""))) {
    out.add(lead + number.replace(/(?<=\d),(?=\d)/g, "1"));
    out.add(lead + number.replace(/(?<=\d),(?=\d)/g, ""));
  }
  // a doubled or trailing `=` after the number (`=30=`)
  const trailing = /^(-?\s*\d+(?:\.\d+)?)\s*=\s*$/.exec(body);
  if (trailing) out.add(lead + trailing[1].trim());
  // a digit read as a letter that looks like it (`=\mathbb{G}` for `= 9`)
  const letter = /^(?:\\math(?:bb|rm|bf|cal)\s*\{\s*([A-Za-z])\s*\}|([A-Za-z]))$/.exec(body);
  const digit = letter ? LOOKALIKE_DIGITS[letter[1] ?? letter[2]] : undefined;
  if (digit) out.add(lead + digit);
  // ...or one inside a number (`=b5` for `= 65`)
  if (/^[\dA-Za-z]+$/.test(body) && /\d/.test(body) && [...body].every((c) => /\d/.test(c) || c in LOOKALIKE_DIGITS)) {
    out.add(lead + [...body].map((c) => LOOKALIKE_DIGITS[c] ?? c).join(""));
  }
  const tail = /^(-?\s*(?:\d+(?:\.\d+)?|\\frac\s*\{\s*\d+\s*\}\s*\{\s*\d+\s*\}))\s*(?:\\q?quad|\\[,;:]|~)\s*[-,.'`^~|/]?\s*(?:\\(?:prime|vee|wedge))?\s*$/.exec(body);
  if (tail) out.add(lead + tail[1].trim());
  // dots after it (`10 . \cdot`): a jaggy mouse's tap or two after her answer — the number alone
  const dots = /^(-?\s*\d+(?:\.\d+)?)\s*(?:(?:\.|\\c?dots?|\\ldots)\s*){1,3}$/.exec(body);
  if (dots) out.add(lead + dots[1].trim());
  for (const v of fractionMisreads(body, mixed)) out.add(lead + v);
  return [...out].filter((v) => v !== read && ANSWER_NUMBER.test(v.slice(lead.length)));
}

/**
 * What a misread of a young student's fraction may have been (only ever taken when it is right, as
 * every `misreadVariants`):
 *  - a mixed number with its whole run into the fraction (`35/6`, `\frac{35}{6}` for `3\frac{5}{6}`):
 *    the gap between the whole and the fraction is lost — each split of the top's digits. Only where a
 *    mixed number is in play (`mixed`, `mixedNumberInPlay`);
 *  - a mixed number with a slash (`3 5/6`), which the engine reads as a product;
 *  - a stacked fraction read as two rows with its bar a rule or a minus between them
 *    (`\begin{array}{c} 5 \\ \hline 6 \end{array}`);
 *  - a letter a digit looks like in its top or bottom (`\frac{S}{6}`).
 */
function fractionMisreads(body: string, mixed: boolean): string[] {
  const out: string[] = [];
  if (mixed) out.push(...squashedMixedReads(body));
  const slashed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(body);
  if (slashed) out.push(`${slashed[1]}\\frac{${slashed[2]}}{${slashed[3]}}`);
  const stacked = /^\\begin\s*\{array\}\s*(?:\{[^{}]*\})?\s*(\d+)\s*\\\\\s*(?:\\hline|-\s*\\\\)\s*(\d+)\s*\\end\s*\{array\}$/.exec(body);
  if (stacked) out.push(`\\frac{${stacked[1]}}{${stacked[2]}}`);
  const lettered = /^\\[dt]?frac\s*\{\s*([\dA-Za-z]+)\s*\}\s*\{\s*([\dA-Za-z]+)\s*\}$/.exec(body);
  const digits = (t: string) => ([...t].every((c) => /\d/.test(c) || c in LOOKALIKE_DIGITS) ? [...t].map((c) => LOOKALIKE_DIGITS[c] ?? c).join("") : null);
  if (lettered && /[A-Za-z]/.test(lettered[1] + lettered[2])) {
    const [t, b] = [digits(lettered[1]), digits(lettered[2])];
    if (t && b) out.push(`\\frac{${t}}{${b}}`);
  }
  return out;
}

/**
 * The mixed numbers a fraction whose top runs on may be, squashed (`52/3`, `\frac{52}{3}` for
 * `5\frac{2}{3}`): each split of the top's digits. Taken for a right answer only where a mixed number
 * is in play (`mixedNumberInPlay`); elsewhere one that is right marks the read as likely misread, to
 * be asked about (`looksMisread`): never a tick, never a ring.
 */
export function squashedMixedReads(body: string): string[] {
  const parts = /^(?:\\[dt]?frac\s*\{\s*(\d{2,4})\s*\}\s*\{\s*(\d+)\s*\}|(\d{2,4})\s*\/\s*(\d+))$/.exec(body.trim());
  if (!parts) return [];
  const top = parts[1] ?? parts[3];
  const bottom = parts[2] ?? parts[4];
  const out: string[] = [];
  for (let k = 1; k < top.length; k++) if (top[k] !== "0") out.push(`${top.slice(0, k)}\\frac{${top.slice(k)}}{${bottom}}`);
  return out;
}

/**
 * `YoungReadContext.rightAnswer` for an arithmetic problem of one line: the read, its `=` aside, is a
 * plain number (`ANSWER_NUMBER`) and `problem = number` holds. Undefined for a problem of more lines.
 */
export function rightAnswerTo(engine: LiveEngine, problem: readonly string[]): ((latex: string) => boolean) | undefined {
  if (problem.length !== 1) return undefined;
  return (latex) => {
    const answer = latex.replace(/^\s*=\s*/, "").trim();
    if (!ANSWER_NUMBER.test(answer)) return false;
    try {
      return engine.analyzeLine(`${problem[0]} = ${answer}`, { mode: "feedback" }).verdict === "ok";
    } catch {
      return false;
    }
  };
}

/** An exponent that is nothing but a plus, a term after it (`5 x^{+} 20`): never meant — the `+` written a little high (an ion's `Na^{+}` has none). */
const SIGN_EXPONENT_RE = /(?<=[\da-zA-Z)}])\s*\^\s*\{\s*\+\s*\}(?=\s*[\da-zA-Z(\\])/g;
/** A `\times` with nothing before it (`\times=2`, `(\times + 1)`): no product — her `x`. */
const LONE_TIMES_RE = /(^|[=(+\-]\s*)\\times(?![a-zA-Z])(?=\s*(?:[=+\-)]|$))/g;
/** A left arrow and what follows it (`3 x=14-2 \Longleftarrow 4`): a note at the side, pointing back. */
const LEFT_ARROW_TAIL_RE = /\s*\\(?:Long|long)?(?:left|Left)arrow(?![a-zA-Z]).*$/;

/**
 * Out of arithmetic, what a messy read of a child's step may have been (real-ink bench, 2026-10-22):
 * a plus written high, read as an exponent (`5 x^{+} 20`); her `x` read as a times sign with nothing
 * to multiply (`\times=2`); a note at the side behind a left arrow (`3 x=14-2 \Longleftarrow 4`); and,
 * when her ink starts with a minus right before its first glyph (`minus`: `inkLeadsWithMinus`), that
 * minus, which the read dropped (`-5x + 20 - 6x` read `5 x^{+} 20-6 x`: the right step was ringed).
 * Each alone, then all together; none drops a number that `keep` (the problem, the line above) has.
 * They are only ever taken to find a step RIGHT (`judgeLine`, the loop's second look before a ring),
 * and each is a confusion of what the ink shows: a variant never makes a ring or a "?".
 */
/**
 * The line's multiplication dots as its ink shows them (SAT v2 end-to-end run, 2026-10-23): a dot stroke
 * that sits clear of the baseline, at the height of the writing beside it (`6 · 9`), not on the line
 * like a decimal point (`6.9`) and not over a letter like an `i`'s dot. Mathpix reads such a dot
 * between two digits as a decimal point (`A = 6.9` for `A = 6 · 9`, a right step ringed), and drops one
 * at the end of a line still being written (`h = 94 ·` read as `h = 94`, an unfinished line judged).
 *
 * `between`: raised dots with writing on both sides; `trailing`: a raised dot after all the line's
 * writing, close to it (the line is not finished).
 */
export function inkTimesDots(strokes: readonly InkStroke[]): { between: number; trailing: boolean } {
  const glyphs = strokes.filter((s) => !isDotStroke(s) && s.bounds.h > 0);
  const out = { between: 0, trailing: false };
  if (glyphs.length === 0) return out;
  const heights = glyphs.filter((s) => !isLevelBar(s.bounds)).map((s) => s.bounds.h).sort((a, b) => a - b);
  const H = heights.length ? heights[Math.floor(heights.length / 2)] : Math.max(...glyphs.map((s) => s.bounds.h));
  if (!(H > 0)) return out;
  const right = Math.max(...glyphs.map((s) => s.bounds.x + s.bounds.w));
  for (const d of strokes.filter(isDotStroke)) {
    const cx = d.bounds.x + d.bounds.w / 2;
    const cy = d.bounds.y + d.bounds.h / 2;
    // the writing beside it, a glyph's height either way
    const near = glyphs.filter((s) => !isLevelBar(s.bounds) && s.bounds.x + s.bounds.w >= cx - 1.5 * H && s.bounds.x <= cx + 1.5 * H);
    const left = near.filter((s) => s.bounds.x + s.bounds.w <= cx);
    const after = near.filter((s) => s.bounds.x >= cx);
    if (left.length === 0) continue;
    const band = near.length ? near : left;
    const top = Math.min(...band.map((s) => s.bounds.y));
    const bottom = Math.max(...band.map((s) => s.bounds.y + s.bounds.h));
    const rel = (cy - top) / Math.max(1e-6, bottom - top);
    if (rel < 0.3 || rel > 0.75) continue;
    if (after.length > 0) out.between += 1;
    else if (cx >= right && cx - right <= 1.5 * H) out.trailing = true;
  }
  return out;
}

/** A read with a decimal point between digits where the ink has a raised dot: those points are `\cdot` (`inkTimesDots`). */
export function timesDotVariant(read: string, between: number): string | null {
  if (between <= 0) return null;
  // every point between digits (`2.5.4` has two): more of them than raised dots, and which is which is unknown
  const decimals = read.match(/\d\s*\.(?=\s*\d)/g) ?? [];
  if (decimals.length === 0 || decimals.length > between) return null;
  return read.replace(/(\d)\s*\.\s*(\d)/g, "$1 \\cdot $2");
}

/** A read Mathpix ended short of the raised dot the ink ends with (`h = 94 ·` read `h = 94`): the line goes on, `\cdot` and all. */
export function withTrailingTimesDot(read: string, trailing: boolean): string {
  if (!trailing || !read.trim() || /(?:\\cdot|\\times|\\div|[-+*/=×·])\s*$/.test(read)) return read;
  return `${read.trimEnd()} \\cdot`;
}

export function readVariants(read: string, minus = false, keep: readonly string[] = [], timesDots = 0): string[] {
  // never a number taken out that the problem or the line above has (a side note's `9` may go; a
  // `9` the work is about may not): a variant must not make right what the ink does not say
  const kept = new Set(keep.flatMap(numbersIn));
  const steps: Array<(s: string) => string> = [
    (s) => s.replace(SIGN_EXPONENT_RE, " + "),
    (s) => s.replace(LONE_TIMES_RE, "$1x"),
    (s) => {
      const noted = s.replace(LEFT_ARROW_TAIL_RE, "");
      return /[=<>]|\\(?:le|ge|leq|geq)(?![a-zA-Z])/.test(noted) ? noted : s;
    },
    (s) => (minus && /^(?:\d|[a-zA-Z(]|\\(?:frac|left|sqrt)(?![a-zA-Z]))/.test(s.trim()) ? `-${s.trim()}` : s),
  ];
  const out: string[] = [];
  const before = numbersIn(read);
  const add = (v: string) => {
    const t = tidy(v);
    if (t === tidy(read) || out.includes(t)) return;
    // the same numbers, in order, but for some a side note held that nothing above has
    const after = numbersIn(t);
    let k = 0;
    for (const n of before) {
      if (n === after[k]) k += 1;
      else if (kept.has(n)) return;
    }
    if (k === after.length) out.push(t);
  };
  for (const step of steps) add(step(read));
  add(steps.reduce((s, step) => step(s), read));
  // a number the page already knows (`keep`: the problem, the line above), misread by one look-alike
  // digit or with its point dropped (`0+1=9` under `2^{3}=8`, `275` for the problem's `2.75`: the
  // Training Center's messy hand, right steps ringed, v1.0): that number put back, one at a time
  for (const v of knownNumberVariants(read, kept)) {
    const t = tidy(v);
    if (t !== tidy(read) && !out.includes(t)) out.push(t);
  }
  // a decimal point the ink shows to be a raised multiplication dot (`inkTimesDots`): the numbers split
  // (`6.9` is `6` and `9`), so the rule above does not apply; a number the work is about is kept
  const dotted = timesDotVariant(read, timesDots);
  if (dotted && !(read.match(/\d+\.\d+/g) ?? []).some((n) => kept.has(n))) {
    const t = tidy(dotted);
    if (t !== tidy(read) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Digits a hand's digit is read as (Mathpix on messy ink): either way round. */
const LOOKALIKE_DIGIT_PAIRS = new Set(["06", "08", "17", "38", "49", "56", "79"].flatMap((p) => [p, p[1] + p[0]]));

/** `n` is `k` misread: one digit a look-alike of `k`'s (the point where `k`'s is), or `k` without its point. */
function misreadOfKnown(n: string, k: string): boolean {
  if (n === k) return false;
  if (k.includes(".") && !n.includes(".") && k.replace(".", "") === n) return true;
  if (n.length !== k.length || n.indexOf(".") !== k.indexOf(".")) return false;
  let diff = 0;
  for (let i = 0; i < n.length; i++) {
    if (n[i] === k[i]) continue;
    if (!LOOKALIKE_DIGIT_PAIRS.has(n[i] + k[i])) return false;
    diff += 1;
  }
  return diff === 1;
}

/** The read with ONE of its numbers that the page does not know put back as a known one it is a misread of (`misreadOfKnown`). */
function knownNumberVariants(read: string, kept: ReadonlySet<string>): string[] {
  // only what she copied: the numbers before the step's last `=` — never its result, which is her own
  // work (`x = 6` for `5x - 4 = 21` stays a slip, though 5 is on the page), nor a line with no `=`
  const end = read.lastIndexOf("=");
  if (kept.size === 0 || end < 0) return [];
  const out: string[] = [];
  for (const m of read.matchAll(/\d+(?:\.\d+)?/g)) {
    const n = m[0];
    const at = m.index ?? 0;
    if (at >= end) break;
    if (kept.has(n)) continue;
    for (const k of kept) {
      if (misreadOfKnown(n, k)) out.push(read.slice(0, at) + k + read.slice(at + n.length));
    }
    if (out.length >= 6) break;
  }
  return out.slice(0, 6);
}

/** The numbers written in a read, unsigned, in order (`12`, `3.5`). */
function numbersIn(latex: string): string[] {
  return latex.match(/\d+(?:\.\d+)?/g) ?? [];
}

/** The line as a young student meant it (see the file comment); unchanged when nothing applies. */
/**
 * One row read as an array (`\begin{array}{l} x=4 \end{array}`, `\begin{aligned} … \end{aligned}`, no
 * row break in it): the row. The same line came back plain or so wrapped, and wrapped it was unknown,
 * a "?" on right work.
 */
const ONE_ROW_RE = /^\s*\\begin\s*\{(array|aligned|gathered)\}(?:\s*\{[^{}]*\})?([^]*?)\\end\s*\{\1\}\s*$/;
function oneRowOf(latex: string): string {
  const m = ONE_ROW_RE.exec(latex);
  // (an array's columns stay: `-3 & -3` is an operation under each side)
  if (!m || /\\\\|\\hline|\\begin/.test(m[2]) || (m[1] === "array" && m[2].includes("&"))) return latex;
  return m[2].replace(/&/g, " ").trim();
}

export function readYoungHand(latex: string, ctx: YoungReadContext): string {
  // her numbers read as words, her long division's bracket read as words and a fraction
  // (a reader's spacing commands are spaces, `\,=\, 47` is `= 47`; one row read as an array is that row)
  let s = bracketOfRead(mathsOfText(oneRowOf(tidyReaderLatex(latex)))).replace(/⌣/g, "\\smile ").replace(/⌢/g, "\\frown ");
  // a letter written low after a number, read as its subscript (`7_{x}`: `NUMBER_SUBSCRIPT_RE`)
  s = s.replace(NUMBER_SUBSCRIPT_RE, (_m, n: string, a?: string, b?: string) => `${n} ${a ?? b}`);
  // a plus written high, read as an exponent with a term after it (`4 x^{+} 3=11`), and her `x` read
  // as a times sign with nothing to multiply (`\times=5`): no maths is either, so they are what she
  // wrote wherever they are (real-ink bench; before, only the second look before a ring tried them)
  s = s.replace(SIGN_EXPONENT_RE, " + ").replace(LONE_TIMES_RE, "$1x");
  // an empty `\text { }` (a tap of the pen read as text) is nothing: `\text { } \approx 12` is `\approx 12`
  s = s.replace(/\\text\s*\{\s*\}/g, " ");
  // a note at the side behind a left arrow (`3 x=14-2 \Longleftarrow 4`): never her line's maths, when
  // what is left is still a relation (real-ink bench: such a line got a "?"; before, only the second
  // look before a ring tried it, and a first line on her own page never had one)
  const noted = s.replace(LEFT_ARROW_TAIL_RE, "");
  if (noted !== s && /[=<>]|\\(?:le|ge|leq|geq)(?![a-zA-Z])/.test(noted)) s = noted;
  // two bars read stacked, and a curved bar wherever it is
  s = tidy(s.replace(STACKED_RE, " = ").replace(CURVED_RE, " = "));
  if (LONE_STRONG_RE.test(s) || (ctx.arithmetic && LONE_ANY_RE.test(s))) return "=";
  if (ctx.arithmetic) {
    s = s.replace(TRAILING_TICK_RE, "$1").trim();
    s = s.replace(LEADING_RE, "= ");
    s = withSignsOfInk(s, ctx.signs);
    s = s.replace(OVERLINED_ANSWER_RE, "$1$2");
  } else {
    // in algebra too, a tick no maths could be (`x=4 \sqrt{ }`: a `√` over nothing is her ✓)
    s = s.replace(TRAILING_SURE_TICK_RE, "$1").trim();
  }
  // between two sides: in arithmetic any look-alike; anywhere, one the engine cannot read on a line of numbers
  const swapped = s.replace(ctx.arithmetic ? MIDDLE_ANY_RE : MIDDLE_UNREADABLE_RE, " = ");
  if (swapped !== s && numbersOnly(swapped)) s = swapped;
  s = tidy(s);
  // a nonsense read of her answer that can only have been the right number (`misreadVariants`)
  if (ctx.arithmetic && ctx.rightAnswer && !ctx.rightAnswer(s)) {
    const meant = misreadVariants(s, ctx.mixed === true).find((v) => ctx.rightAnswer?.(v));
    if (meant) return meant;
  }
  return s === tidy(latex) ? latex : s;
}

// ---------------------------------------------------------------- what is on the page but no maths

/**
 * Her own tick: ONE stroke shaped like a ✓ — two straight-ish arms meeting at its lowest point, the
 * corner in the left half, the long arm reaching up to the top on the right and at least 1.3 times
 * the short one, which rises less — drawn in either direction (a young hand draws it from the top of
 * the long arm down, then up the short one), its short arm slanting or straight down. A `√` drawn without its bar is the same shape: it is
 * only taken for a tick at the end of an answer in arithmetic (`ownTicks`). A `7`, a `2`, an `L` end
 * at their lowest point or at the bottom; a `v` or a `U` has arms of one length.
 */
export function isTickStroke(s: InkStroke): boolean {
  if (s.segments.length !== 1) return false;
  const pts = s.segments[0];
  const { y, w, h } = s.bounds;
  if (pts.length < 4 || w <= 0 || h <= 0 || w > 2.5 * h || h > 2.5 * w) return false;
  let v = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i].y > pts[v].y) v = i;
  if (v === 0 || v === pts.length - 1) return false;
  const corner = pts[v];
  const [left, right] = pts[0].x <= pts[pts.length - 1].x ? [pts[0], pts[pts.length - 1]] : [pts[pts.length - 1], pts[0]];
  // the short arm may come straight down (the corner right under where it starts: a real child's ✓)
  if (corner.x < left.x - 0.05 * w || corner.x >= right.x || corner.x - left.x > 0.5 * (right.x - left.x)) return false;
  if (right.y > y + 0.3 * h || left.y > corner.y - 0.2 * h || left.y <= right.y) return false;
  const long = Math.hypot(right.x - corner.x, right.y - corner.y);
  const short = Math.hypot(left.x - corner.x, left.y - corner.y);
  return long >= 1.3 * short && strokeLength(s) <= 1.4 * (long + short);
}

/**
 * The ticks a young student drew after her answer on this line (`isTickStroke`, its strokes): at its
 * right end, nothing of the line further right than the tick's short arm. She ticks her own sums when
 * she is done; read with her answer it is `\checkmark`, `\vee`, or — `= 11 ✓` — `=11^{2}`, and the
 * right 11 was ringed. Only in arithmetic (the caller's to know): in algebra it may be a `√`.
 */
export function ownTicks(strokes: readonly InkStroke[]): InkStroke[] {
  const rest = [...strokes];
  const ticks: InkStroke[] = [];
  for (;;) {
    const last = rest.reduce<InkStroke | null>((m, s) => (!m || s.bounds.x + s.bounds.w > m.bounds.x + m.bounds.w ? s : m), null);
    if (!last || !isTickStroke(last)) return ticks;
    const others = rest.filter((s) => s !== last);
    const reach = Math.max(-Infinity, ...others.map((s) => s.bounds.x + s.bounds.w));
    if (reach > last.bounds.x + 0.35 * last.bounds.w) return ticks;
    ticks.push(last);
    rest.splice(rest.indexOf(last), 1);
  }
}

/**
 * A line of nothing but taps of the pen: every stroke a dot (`isDotStroke`) or no bigger, either way,
 * than a quarter of the hand's glyphs (`glyph`: `medianStrokeHeight` of the screen's writing). Never
 * read — Mathpix answers `\text{-}` for one dot and "content not found" for a few — so never given a
 * "?" either. A dot that is part of a line (a decimal point, the dot of an `i`) is read with it.
 */
export function isSpeckLine(strokes: readonly InkStroke[], glyph: number): boolean {
  return strokes.length > 0 && strokes.every((s) => isDotStroke(s) || Math.max(s.bounds.w, s.bounds.h) <= 0.25 * glyph);
}
