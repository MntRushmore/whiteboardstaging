import { beforeAll, describe, expect, it } from "vitest";
import type { LiveEngine, Rect } from "../contracts";
import { cellOf, splitAcrossProblems, type ProblemCell } from "../chat/cells";
import { splitInk } from "../diagrams";
import { getEngine } from "../engine";
import { analyzeColumn } from "../localSolve";
import { isLoneRelation } from "../policy";
import { clusterLines, isEqualsPair, medianStrokeHeight, unionRects } from "../strokeClusters";
import { answerAfterRestatedEnd, inkLeadsWithMinus, isSignsOnly, isSpeckLine, isTickStroke, leadingSigns, misreadVariants, mixedNumberInPlay, ownTicks, readVariants, readYoungHand, rightAnswerTo } from "../youngHand";
import { negativeAnswers, PHOTO_HEADS, youngGlyphs, youngInk, youngLine, type Pt } from "../__fixtures__/youngInk";
import { CORPUS } from "@/__eval__/corpus";
import { tidyReaderLatex } from "../engine/spacing";
import { judgeLineOf, youngReadOf } from "../../brain/index";

const ARITHMETIC = { arithmetic: true };
const ANYWHERE = { arithmetic: false };

describe("readYoungHand: a wobbly `=` as Mathpix reads it", () => {
  it("a curved bar (`\\smile`, `\\frown`) is never maths at school: always `=`", () => {
    for (const ctx of [ARITHMETIC, ANYWHERE]) {
      expect(readYoungHand("\\smile", ctx)).toBe("=");
      expect(readYoungHand("\\frown", ctx)).toBe("=");
      expect(readYoungHand("\\smile 7", ctx)).toBe("= 7");
      expect(readYoungHand("X \\smile 7", ctx)).toBe("X = 7");
      expect(readYoungHand("4+3 \\frown 7", ctx)).toBe("4+3 = 7");
      expect(readYoungHand("⌣ 9", ctx)).toBe("= 9");
      expect(readYoungHand("\\smallsmile11", ctx)).toBe("= 11");
    }
  });

  it("two bars read stacked are one `=`", () => {
    expect(readYoungHand("\\underset{\\smile}{\\frown}", ANYWHERE)).toBe("=");
    expect(readYoungHand("\\frac{-}{-}", ANYWHERE)).toBe("=");
    expect(readYoungHand("\\stackrel{\\frown}{\\smile} 9", ANYWHERE)).toBe("= 9");
    expect(readYoungHand("\\frac{\\sim}{-} 7", ARITHMETIC)).toBe("= 7");
    // a real fraction stays one
    expect(readYoungHand("\\frac{1}{2}", ARITHMETIC)).toBe("\\frac{1}{2}");
  });

  it("a relation look-alike alone on a line is an `=` waiting for its answer", () => {
    for (const read of ["\\asymp", "\\approx", "\\sim", "\\sim \\sim", "\\simeq", "\\cong", "\\equiv", "≈", "~", "= ="]) {
      expect(readYoungHand(read, ANYWHERE), read).toBe("=");
      expect(isLoneRelation(readYoungHand(read, ANYWHERE))).toBe(true);
    }
    // a lone curved bar read as a set sign, a wedge, a `v`, or a lone minus: in arithmetic only
    for (const read of ["\\cup", "\\cap", "\\wedge", "\\vee", "v", "-"]) {
      expect(readYoungHand(read, ARITHMETIC), read).toBe("=");
      expect(readYoungHand(read, ANYWHERE), read).toBe(read);
    }
  });

  it("in arithmetic, a look-alike starting the line is the `=` of her answer", () => {
    expect(readYoungHand("\\approx 7", ARITHMETIC)).toBe("= 7");
    expect(readYoungHand("\\asymp 11", ARITHMETIC)).toBe("= 11");
    expect(readYoungHand("\\sim9", ARITHMETIC)).toBe("= 9");
    expect(readYoungHand("\\cup 7", ARITHMETIC)).toBe("= 7");
    expect(readYoungHand("v 9", ARITHMETIC)).toBe("= 9");
    expect(readYoungHand("\\approx 3.75", ARITHMETIC)).toBe("= 3.75");
    expect(readYoungHand("\\sim \\sim 12", ARITHMETIC)).toBe("= 12");
    // a minus before a number is a negative number
    expect(readYoungHand("-7", ARITHMETIC)).toBe("-7");
    // ...and elsewhere `\approx 2.41` under `x = 1 + \sqrt{2}` is meant
    expect(readYoungHand("\\approx 2.41", ANYWHERE)).toBe("\\approx 2.41");
    expect(readYoungHand("\\sim 7", ANYWHERE)).toBe("\\sim 7");
  });

  it("between two sides: any look-alike in arithmetic, elsewhere only one the engine cannot read on a line of numbers", () => {
    expect(readYoungHand("4+3 \\approx 7", ARITHMETIC)).toBe("4+3 = 7");
    expect(readYoungHand("4+3\\asymp7", ARITHMETIC)).toBe("4+3 = 7");
    expect(readYoungHand("5+6 \\equiv 11", ARITHMETIC)).toBe("5+6 = 11");
    expect(readYoungHand("4+3 \\asymp 7", ANYWHERE)).toBe("4+3 = 7");
    expect(readYoungHand("(2+3) \\sim (1+4)", ANYWHERE)).toBe("(2+3) = (1+4)");
  });

  it("a genuine `\\approx`, `\\cong`, `\\sim` or `\\equiv` stays", () => {
    for (const read of [
      "48+31 \\approx 80",
      "x \\approx 2.41",
      "\\sqrt{2} \\approx 1.41",
      "\\pi \\approx 3.14",
      "\\triangle ABC \\cong \\triangle DEF",
      "\\overline{AB} \\cong \\overline{CD}",
      "X \\sim N(0, 1)",
      "17 \\equiv 2 \\pmod{5}",
      "a \\equiv b",
      "y \\approx 0.5 x",
    ]) {
      expect(readYoungHand(read, ANYWHERE), read).toBe(read);
    }
  });

  it("in arithmetic, the tick she drew after her answer is no part of it", () => {
    expect(readYoungHand("=7 \\checkmark", ARITHMETIC)).toBe("=7");
    expect(readYoungHand("=9 \\vee", ARITHMETIC)).toBe("=9");
    expect(readYoungHand("= 11 v", ARITHMETIC)).toBe("= 11");
    expect(readYoungHand("=9\\sqrt{}", ARITHMETIC)).toBe("=9");
    expect(readYoungHand("=7 \\text { ✓ }", ARITHMETIC)).toBe("=7");
    expect(readYoungHand("\\asymp 7 \\checkmark", ARITHMETIC)).toBe("= 7");
    // ...not in algebra, where `2v` is two v's
    expect(readYoungHand("x = 2v", ANYWHERE)).toBe("x = 2v");
    expect(readYoungHand("=9 \\vee", ANYWHERE)).toBe("=9 \\vee");
  });

  it("numbers Mathpix took for words are maths; words stay words (the Training Center's bench, 2026-10-21)", () => {
    expect(readYoungHand("\\text { 767-336 }", ANYWHERE)).toBe("767-336");
    expect(readYoungHand("\\text { = } 431", ARITHMETIC)).toBe("= 431");
    expect(readYoungHand("\\text { 5/6 }", ANYWHERE)).toBe("5/6");
    expect(readYoungHand("\\text { -9 }", ANYWHERE)).toBe("-9");
    expect(readYoungHand("\\text { 3R3 }", ARITHMETIC)).toBe("3R3");
    for (const words of ["\\text { O }", "\\text{apples}", "3 \\text { cm }", "\\text { 3 bags }"]) expect(readYoungHand(words, ANYWHERE), words).toBe(words);
  });

  it("a long-division bracket read as words and a fraction is the bracket, its quotient over it", () => {
    const bracket = "\\begin{array}{r} 16 \\\\ 9)\\overline{144} \\end{array}";
    expect(readYoungHand("\\text { 9) } \\frac{16}{144}", ARITHMETIC)).toBe(bracket);
    expect(readYoungHand("\\text { g) } \\frac{16}{144}", ARITHMETIC)).toBe(bracket);
    expect(readYoungHand("9) \\frac{16}{144}", ANYWHERE)).toBe(bracket);
    // a fraction alone, or after anything else, stays
    expect(readYoungHand("\\frac{16}{144}", ARITHMETIC)).toBe("\\frac{16}{144}");
    expect(readYoungHand("x) \\frac{16}{144}", ANYWHERE)).toBe("x) \\frac{16}{144}");
  });

  it("in algebra too, a tick no maths could be is no part of the answer; a `v` may be a letter", () => {
    expect(readYoungHand("x=4 \\sqrt{ }", ANYWHERE)).toBe("x=4");
    expect(readYoungHand("x = 4 \\checkmark", ANYWHERE)).toBe("x = 4");
    expect(readYoungHand("x = \\sqrt{2}", ANYWHERE)).toBe("x = \\sqrt{2}");
    expect(readYoungHand("x = 2v", ANYWHERE)).toBe("x = 2v");
  });

  it("text-mode junk in a read of her numbers: a CJK or kana stroke goes, a full-width sign is itself, a bar touching a digit is a 1 (real-ink bench, re-said)", () => {
    expect(readYoungHand("\\text { の - } 4", ANYWHERE)).toBe("- 4");
    expect(readYoungHand("\\text { |5 }", ARITHMETIC)).toBe("15");
    expect(readYoungHand("\\text { 2| }", ANYWHERE)).toBe("21");
    expect(readYoungHand("\\text {－} 3", ANYWHERE)).toBe("- 3");
    // words, and text that is still no maths without the junk, stay as read
    expect(readYoungHand("\\text { apples }", ANYWHERE)).toBe("\\text { apples }");
    expect(readYoungHand("\\text { ご }", ANYWHERE)).toBe("\\text { ご }");
    expect(readYoungHand("|x - 3| = 5", ANYWHERE)).toBe("|x - 3| = 5");
  });

  it("a letter written low after a number is its next factor, not its subscript; a letter's subscript stays", () => {
    expect(readYoungHand("=7_{x}+2", ANYWHERE)).toBe("=7 x+2");
    expect(readYoungHand("12_{y} = 24", ANYWHERE)).toBe("12 y = 24");
    for (const read of ["a_{n} = 2n + 1", "x_{1} + x_{2} = 5", "\\log_{b} 8 = 3", "101_{2} = 5", "v_{0} = 3"]) {
      expect(readYoungHand(read, ANYWHERE), read).toBe(read);
    }
  });

  it("a plus written high (`x^{+}` with a term after it) is a plus, and a times sign with nothing to multiply is her x, on any line", () => {
    expect(readYoungHand("4 x^{+} 3=11", ANYWHERE)).toBe("4 x + 3=11");
    expect(readYoungHand("-3 y^{+} 10-2 y", ANYWHERE)).toBe("-3 y + 10-2 y");
    expect(readYoungHand("\\times=5", ANYWHERE)).toBe("x=5");
    expect(readYoungHand("2(\\times+1)=8", ANYWHERE)).toBe("2(x+1)=8");
    // an ion's charge, a product, and a line still being written stay as read
    for (const read of ["\\mathrm{Na}^{+}", "3 \\times 4=12", "6 \\times", "\\times 3 \\quad \\times 3"]) {
      expect(readYoungHand(read, ANYWHERE), read).toBe(read);
    }
  });

  it("leaves every line of the eval corpus as it is (algebra, geometry, trigonometry, calculus, statistics …), its spacing commands aside", () => {
    const changed: string[] = [];
    // `\,` and the like are spaces (`tidyReaderLatex`): a line differing only in them is as it was
    const same = (a: string, b: string) => a === b || a.replace(/\s+/g, "") === tidyReaderLatex(b).replace(/\s+/g, "");
    for (const p of CORPUS) {
      const arithmetic = p.lines.every((l) => !/[a-zA-Z\\]/.test(l.replace(/\\(?:frac|dfrac|times|div|cdot|left|right)/g, "")) && /\d/.test(l));
      for (const l of p.lines) if (!same(readYoungHand(l, { arithmetic }), l)) changed.push(`${p.id}: ${l}`);
    }
    expect(changed).toEqual([]);
  });

  it("a read with nothing to change is returned as it came", () => {
    for (const read of ["=7", "7+2=9", "2x + 3 = 11", "\\frac{1}{2} + \\frac{1}{4} = \\frac{3}{4}", "14", "x^{2} - 4 = 0", "-3"]) {
      expect(readYoungHand(read, ARITHMETIC), read).toBe(read);
      expect(readYoungHand(read, ANYWHERE), read).toBe(read);
    }
  });
});

describe("answerAfterRestatedEnd: the end of the problem written again beside it, then the answer", () => {
  it("is the answer to the problem", () => {
    expect(answerAfterRestatedEnd("3=7", "4+3")).toBe("= 7");
    expect(answerAfterRestatedEnd("3 = 7", "4 + 3")).toBe("= 7");
    expect(answerAfterRestatedEnd("+3=7", "4+3")).toBe("= 7");
    expect(answerAfterRestatedEnd("3 = 17", "14 + 3")).toBe("= 17");
    expect(answerAfterRestatedEnd("\\frac{1}{4} = \\frac{3}{4}", "\\frac{1}{2} + \\frac{1}{4}")).toBe("= \\frac{3}{4}");
    expect(answerAfterRestatedEnd("4 = 2", "8 \\div 4")).toBe("= 2");
  });

  it("but not the whole problem again, another number, or no answer", () => {
    expect(answerAfterRestatedEnd("4+3=7", "4+3")).toBeNull();
    expect(answerAfterRestatedEnd("13=17", "4+3")).toBeNull();
    expect(answerAfterRestatedEnd("3=17", "4+13")).toBeNull();
    expect(answerAfterRestatedEnd("3=", "4+3")).toBeNull();
    expect(answerAfterRestatedEnd("=7", "4+3")).toBeNull();
    expect(answerAfterRestatedEnd("3=x", "4+3")).toBeNull();
    expect(answerAfterRestatedEnd("7", "4+3")).toBeNull();
  });
});

describe("isTickStroke / ownTicks: her own tick after her answer", () => {
  const one = (pts: Array<[number, number]>) => youngInk([pts.map(([x, y]) => ({ x, y }))])[0];

  it("a ✓ in one stroke, drawn either way, is a tick", () => {
    const [down] = youngInk(youngGlyphs.tick(300, 100, 95));
    expect(isTickStroke(down)).toBe(true);
    // the way an adult draws it: short arm first, then up the long one
    expect(isTickStroke(one([[300, 140], [310, 150], [330, 175], [350, 150], [380, 120], [400, 100]]))).toBe(true);
  });

  it("a ✓ whose short arm comes straight down is a tick too (real-ink bench: read into `-4` as `-4 \\quad-`)", () => {
    // re-drawn, not a child's ink: straight down a quarter of its height, then a long slant up right
    expect(isTickStroke(one([[300, 138], [300, 144], [301, 150], [315, 142], [340, 125], [368, 101]]))).toBe(true);
    expect(isTickStroke(one([[368, 101], [340, 125], [315, 142], [301, 150], [300, 144], [300, 138]]))).toBe(true);
  });

  it("a 7, a 2, an L, a v, a U, a 1 are not", () => {
    const [seven] = youngInk(youngGlyphs.seven(100, 100, 100));
    expect(isTickStroke(seven)).toBe(false);
    expect(isTickStroke(youngInk(youngGlyphs.one(100, 100, 100))[0])).toBe(false);
    expect(isTickStroke(one([[100, 110], [130, 100], [150, 120], [100, 180], [160, 180]]))).toBe(false);
    expect(isTickStroke(one([[100, 100], [100, 150], [100, 180], [140, 180]]))).toBe(false);
    expect(isTickStroke(one([[100, 100], [115, 140], [130, 180], [145, 140], [160, 100]]))).toBe(false);
    expect(isTickStroke(one([[100, 100], [102, 160], [130, 180], [158, 160], [160, 95]]))).toBe(false);
    // a tick in two strokes is no one stroke's shape
    expect(isTickStroke({ ...youngInk(youngGlyphs.tick(300, 100, 95))[0], segments: [[{ x: 300, y: 140 }, { x: 330, y: 175 }], [{ x: 330, y: 175 }, { x: 400, y: 100 }]] })).toBe(false);
  });

  it("a tick at the end of `= 11` is hers; one with ink further right, or a digit at the end, is not", () => {
    const ink = youngInk(youngLine("=11✓", 200, 100));
    expect(ownTicks(ink)).toEqual([ink[4]]);
    expect(ownTicks(ink.slice(0, 4))).toEqual([]);
    expect(ownTicks([ink[4]])).toEqual([ink[4]]);
    const [after] = youngInk(youngGlyphs.seven(ink[4].bounds.x + ink[4].bounds.w + 20, 100, 100));
    expect(ownTicks([...ink, after])).toEqual([]);
  });
});

describe("isSpeckLine: taps of the pen", () => {
  it("a line of dots, or of marks a quarter of a glyph, is no line; with a glyph in it, it is", () => {
    const dots = youngInk([...youngGlyphs.dot(100, 100), ...youngGlyphs.dot(108, 102), ...youngGlyphs.dot(126, 100)]);
    expect(isSpeckLine(dots, 8)).toBe(true);
    expect(isSpeckLine(dots.slice(0, 1), 80)).toBe(true);
    const flick = youngInk([[{ x: 100, y: 100 }, { x: 108, y: 104 }, { x: 114, y: 106 }]]);
    expect(isSpeckLine(flick, 80)).toBe(true);
    expect(isSpeckLine(flick, 20)).toBe(false);
    const seven = youngInk(youngGlyphs.seven(130, 60, 100));
    expect(isSpeckLine([...dots, ...seven], 80)).toBe(false);
    expect(isSpeckLine([], 80)).toBe(false);
  });
});

describe("the reported board, synthetic: `= 7 ✓`, `= 9`, `= 11 ✓`, `= 9 ✓` beside four sums, taps of the pen", () => {
  let engine: LiveEngine;
  beforeAll(async () => {
    engine = await getEngine();
  }, 60_000);

  // the tutor's problems where the chat puts four (cells 752 x 400), its ink ~30 px tall
  const problems: Array<{ n: number; latex: string; head: Rect; answer: string; read: string }> = [
    { n: 1, latex: "4+3", head: { x: 62, y: 86, w: 120, h: 30 }, answer: "=7✓", read: "\\approx 7" },
    { n: 2, latex: "7+2", head: { x: 814, y: 86, w: 130, h: 30 }, answer: "=9", read: "=9" },
    { n: 3, latex: "5+6", head: { x: 62, y: 486, w: 130, h: 30 }, answer: "=11✓", read: "\\asymp 11" },
    { n: 4, latex: "8+1", head: { x: 814, y: 486, w: 122, h: 30 }, answer: "=9✓", read: "\\smile 9" },
  ];
  const cells: ProblemCell[] = problems.map((p) => ({ key: `hb_${p.n}`, n: p.n, lines: [p.latex], head: p.head, cell: { x: p.n % 2 ? 48 : 800, y: p.n <= 2 ? 72 : 472, w: 752, h: 400 } }));

  it("each answer is one line, her tick and the taps in none; read as she wrote them, all four are right", () => {
    const answers = problems.map((p) => youngInk(youngLine(p.answer, p.head.x + p.head.w + 30, p.head.y - 20)));
    const taps = youngInk([...youngGlyphs.dot(1460, 748), ...[0, 8, 24, 33, 45].flatMap((dx) => youngGlyphs.dot(1472 + dx, 405))]);
    const ink = [...answers.flat(), ...taps];
    const split = splitInk(ink, [], { zoom: 0.49 });
    expect(split.writing).toHaveLength(ink.length);
    const glyph = medianStrokeHeight(split.writing);
    const byId = new Map(ink.map((s) => [s.id as string, s]));
    const lines = clusterLines(split.writing, [], [], { zoom: 0.49 })
      .map((l) => l.strokeIds.map((id) => byId.get(id)!))
      .filter((strokes) => !isSpeckLine(strokes, glyph));
    expect(lines).toHaveLength(4);
    for (const [k, p] of problems.entries()) {
      const strokes = lines.find((l) => l.includes(answers[k][0]))!;
      const cell = cellOf(unionRects(strokes.map((s) => s.bounds)), cells);
      expect(cell?.n).toBe(p.n);
      const ticks = ownTicks(strokes);
      expect(ticks.length, p.answer).toBe(p.answer.endsWith("✓") ? 1 : 0);
      // what is read is her `=` and her number, every stroke of them
      expect(strokes.filter((s) => !ticks.includes(s))).toEqual(answers[k].filter((s) => !ticks.includes(s)));
      const latex = readYoungHand(p.read, { arithmetic: true });
      expect(isLoneRelation(latex)).toBe(false);
      expect(analyzeColumn(engine, [p.latex, latex], "feedback")[1]).toMatchObject({ verdict: "ok" });
    }
  });
});

describe("readYoungHand: what the engine makes of her answers once they read as she wrote them", () => {
  let engine: LiveEngine;
  // the engine's modules load on first use: slow on a busy machine
  beforeAll(async () => {
    engine = await getEngine();
  }, 60_000);

  const judged = (problem: string, read: string) => analyzeColumn(engine, [problem, readYoungHand(read, ARITHMETIC)], "feedback")[1];

  it("right answers are right", () => {
    expect(judged("4+3", "\\approx 7")).toMatchObject({ verdict: "ok" });
    expect(judged("5+6", "\\asymp 11")).toMatchObject({ verdict: "ok" });
    expect(judged("7+2", "=9 \\vee")).toMatchObject({ verdict: "ok" });
    expect(judged("8+1", "\\smile 9")).toMatchObject({ verdict: "ok" });
    expect(judged("4+3", "4+3 \\asymp 7")).toMatchObject({ verdict: "ok" });
  });

  it("and a wrong one is still wrong", () => {
    expect(judged("4+3", "\\approx 8")).toMatchObject({ verdict: "mismatch" });
    expect(judged("5+6", "\\smile 12")).toMatchObject({ verdict: "mismatch" });
  });

  it("a negative answer keeps its minus, and is judged right — or wrong — as written", () => {
    for (const [problem, read] of [
      ["-3 - 7", "=-10"],
      ["-3 - 7", "= - 10"],
      ["-3 - 7", "-3-7=-10"],
      ["-12 + 9", "=-3"],
      ["-12 + 9", "\\approx -3"],
      ["-12 + 9", "\\asymp -3"],
      ["(-4)(-3)", "=12"],
      ["(-6) \\times (-9)", "\\simeq 54"],
    ]) {
      // a minus read is a minus kept
      expect((readYoungHand(read, ARITHMETIC).match(/-/g) ?? []).length, read).toBe((read.match(/-/g) ?? []).length);
      expect(judged(problem, read), `${problem} | ${read}`).toMatchObject({ verdict: "ok" });
    }
    expect(readYoungHand("=-10", ARITHMETIC)).toBe("=-10");
    expect(readYoungHand("\\approx -3", ARITHMETIC)).toBe("= -3");
    // the minus is not rewritten away, nor added
    expect(judged("-3 - 7", "=10")).toMatchObject({ verdict: "mismatch" });
    expect(judged("-12 + 9", "=3")).toMatchObject({ verdict: "mismatch" });
    expect(judged("(-4)(-3)", "=-12")).toMatchObject({ verdict: "mismatch" });
  });
});

describe("negative answers: the signs as the ink has them", () => {
  const board = negativeAnswers(PHOTO_HEADS);

  it("leadingSigns: `= -` for an `=` and a minus apart, `=` for a wave under a bar, `-` for a minus", () => {
    expect(leadingSigns(youngInk([...board.one.eq, ...board.one.minus, ...board.one.ten]))).toBe("=-");
    expect(leadingSigns(youngInk([...board.three.eq, ...board.three.minus, ...board.three.three]))).toBe("=-");
    expect(leadingSigns(youngInk([...board.four.eq, ...board.four.digits]))).toBe("=");
    expect(leadingSigns(youngInk([...board.three.minus, ...board.three.three]))).toBe("-");
    expect(leadingSigns(youngInk(youngLine("=7", 100, 100)))).toBe("=");
    // a bar traced twice is one minus
    expect(leadingSigns(youngInk([youngGlyphs.bar(100, 150, 60), youngGlyphs.bar(102, 152, 58), ...youngGlyphs.three(180, 100, 83)]))).toBe("-");
  });

  it("…and nothing for a line with no bar before its number, nothing but bars, or a 7 whose top bar is a stroke of its own", () => {
    expect(leadingSigns(youngInk(youngLine("11", 100, 100)))).toBeNull();
    expect(leadingSigns(youngInk([...board.one.eq, ...board.one.minus]))).toBeNull();
    const seven = [youngGlyphs.bar(200, 100, 55), [{ x: 255, y: 100 }, { x: 240, y: 150 }, { x: 225, y: 200 }]];
    expect(leadingSigns(youngInk([...youngGlyphs.equals(100, 130), ...seven]))).toBe("=");
    // three bars one over another: no telling
    expect(leadingSigns(youngInk([youngGlyphs.bar(100, 100, 50), youngGlyphs.bar(100, 120, 50), youngGlyphs.bar(100, 140, 50), ...youngGlyphs.one(180, 80, 100)]))).toBeNull();
  });

  it("in arithmetic, Mathpix's signs give way to the ink's when it read no more of them", () => {
    const signed = (read: string, signs: string) => readYoungHand(read, { arithmetic: true, signs });
    // a wobbly `=` read as a minus — a right 54 ringed
    expect(signed("-54", "=")).toBe("= 54");
    // a minus it dropped, or swapped round
    expect(signed("=3", "=-")).toBe("= -3");
    expect(signed("-3", "=-")).toBe("= -3");
    expect(signed("-=3", "=-")).toBe("= -3");
    expect(signed("10", "=-")).toBe("= -10");
    expect(signed("54", "=")).toBe("= 54");
    // what it read as the ink has it stands
    expect(signed("=-10", "=-")).toBe("=-10");
    expect(signed("=54", "=")).toBe("=54");
    // more signs read than the ink's bars say: the read stands (a minus is never taken away)
    expect(signed("=-3", "=")).toBe("=-3");
    // not an answer of signs and a number, or not arithmetic: untouched
    expect(signed("-3-7=-10", "-")).toBe("-3-7=-10");
    expect(readYoungHand("-54", { arithmetic: false, signs: "=" })).toBe("-54");
  });

  it("isSignsOnly: `-`, `=`, `= -` with no number yet", () => {
    expect(isSignsOnly(youngInk(board.two.minus))).toBe(true);
    expect(isSignsOnly(youngInk([...board.three.eq, ...board.three.minus]))).toBe(true);
    expect(isSignsOnly(youngInk([...board.one.eq, ...youngGlyphs.dot(150, 150)]))).toBe(true);
    expect(isSignsOnly(youngInk([...board.three.eq, ...board.three.minus, ...board.three.three]))).toBe(false);
    expect(isSignsOnly(youngInk(youngGlyphs.dot(150, 150)))).toBe(false);
  });

  it("the board: each answer one line, problem 1's not joined to the minus under problem 2, no `≡`", () => {
    const ink = (s: Pt[][]) => youngInk(s);
    const one = ink([...board.one.eq, ...board.one.minus, ...board.one.ten]);
    const two = ink(board.two.minus);
    const three = ink([...board.three.eq, ...board.three.minus, ...board.three.three]);
    const four = ink([...board.four.eq, ...board.four.digits]);
    const all = [...one, ...two, ...three, ...four];
    const cells: ProblemCell[] = PHOTO_HEADS.map((h, i) => ({
      key: `hb_${i + 1}`,
      n: i + 1,
      lines: [["-3 - 7", "(-4)(-3)", "-12 + 9", "(-6) \\times (-9)"][i]],
      head: { x: h.x, y: h.y, w: h.r - h.x, h: 30 },
      cell: { x: i % 2 ? 800 : 48, y: i < 2 ? 72 : 472, w: 752, h: 400 },
    }));
    const split = splitInk(all, [], { zoom: 0.49 });
    expect(split.writing).toHaveLength(all.length);
    const ids = (s: readonly { id: string }[]) => s.map((x) => x.id).sort();
    // the clusterer alone runs problem 1's 0 into problem 2's minus, a row apart only by the layout
    const joined = clusterLines(split.writing, [], [], { zoom: 0.49 });
    expect(joined.find((l) => l.strokeIds.includes(two[0].id))?.strokeIds).toHaveLength(6);
    const lines = clusterLines(split.writing, [], [], { zoom: 0.49, apart: (g) => splitAcrossProblems(g, cells) });
    const lineOf = (s: { id: string }) => [...(lines.find((l) => l.strokeIds.includes(s.id as never))?.strokeIds ?? [])].sort();
    expect(lineOf(one[0])).toEqual(ids(one));
    expect(lineOf(two[0])).toEqual(ids(two));
    expect(lineOf(three[0])).toEqual(ids(three));
    expect(lineOf(four[0])).toEqual(ids(four));
    // problem 3's `=` is two bars and its minus a third beside them, not one `≡`
    expect(isEqualsPair(three[0].bounds, three[1].bounds, three.map((s) => s.bounds))).toBe(true);
    expect(isEqualsPair(three[1].bounds, three[2].bounds, three.map((s) => s.bounds))).toBe(false);
    expect(isEqualsPair(three[0].bounds, three[2].bounds, three.map((s) => s.bounds))).toBe(false);
    // each in its problem's cell
    for (const [k, strokes] of [one, two, three, four].entries()) expect(cellOf(unionRects(strokes.map((s) => s.bounds)), cells)?.n).toBe(k + 1);
  });
});

describe("misreadVariants / rightAnswer: a nonsense read of her answer that can only have been the right number", () => {
  let engine: LiveEngine;
  beforeAll(async () => {
    engine = await getEngine();
  }, 60_000);

  it("a comma no thousands separator could be is a short 1 (or a tap); a spaced tail after the number is her tick", () => {
    expect(misreadVariants("9,08")).toEqual(["9108", "908"]);
    expect(misreadVariants("= 9,08")).toEqual(["= 9108", "= 908"]);
    expect(misreadVariants("-4 \\quad-")).toEqual(["-4"]);
    expect(misreadVariants("27 \\quad ,")).toEqual(["27"]);
    // a number as it is, a thousands separator, maths, words: nothing to try
    expect(misreadVariants("1,500")).toEqual([]);
    expect(misreadVariants("12,345")).toEqual([]);
    expect(misreadVariants("9108")).toEqual([]);
    expect(misreadVariants("4 + 3")).toEqual([]);
    expect(misreadVariants("x \\quad -")).toEqual([]);
  });

  it("is taken only when it is the right answer: a nonsense read never becomes a wrong one", () => {
    const right = (problem: string) => ({ arithmetic: true, rightAnswer: rightAnswerTo(engine, [problem]) });
    expect(readYoungHand("9,08", right("414 \\times 22"))).toBe("9108");
    expect(readYoungHand("-4 \\quad-", right("-7 + 3"))).toBe("-4");
    expect(readYoungHand("= 9,08", right("414 \\times 22"))).toBe("= 9108");
    // no variant is right: the read stands (the loop asks or waits, as before) — never a ring
    expect(readYoungHand("9,08", right("414 \\times 23"))).toBe("9,08");
    expect(readYoungHand("-5 \\quad-", right("-7 + 3"))).toBe("-5 \\quad-");
    // a read that is right already, or a thousands separator, is left alone
    expect(readYoungHand("1,500", right("1000 + 500"))).toBe("1,500");
    // in algebra nothing is tried
    expect(readYoungHand("-4 \\quad-", { arithmetic: false, rightAnswer: () => true })).toBe("-4 \\quad-");
    // a problem of more than one line has no single answer to check against
    expect(rightAnswerTo(engine, ["4 + 3", "2 + 1"])).toBeUndefined();
  });

  it("a trailing `=`, a digit read as a letter, an empty text before a wavy `=` (real-ink bench, pen)", () => {
    const right = (problem: string) => ({ arithmetic: true, rightAnswer: rightAnswerTo(engine, [problem]) });
    expect(readYoungHand("=30=", right("2 \\times 5 \\times 3"))).toBe("=30");
    expect(readYoungHand("=\\mathbb{G}", right("7+2"))).toBe("=9");
    expect(readYoungHand("=b5", right("58 + 7"))).toBe("=65");
    expect(readYoungHand("=b5", right("58 + 8"))).toBe("=b5");
    expect(readYoungHand("\\text { } \\approx 12", right("3 \\times 4"))).toBe("= 12");
    // never toward a wrong answer
    expect(readYoungHand("=\\mathbb{G}", right("7+3"))).toBe("=\\mathbb{G}");
    expect(readYoungHand("=31=", right("2 \\times 5 \\times 3"))).toBe("=31=");
  });

  it("in arithmetic a whole number under a rule read with its bar over it is the number", () => {
    expect(readYoungHand("\\overline{544}", ARITHMETIC)).toBe("544");
    expect(readYoungHand("= \\overline{544}", ARITHMETIC)).toBe("= 544");
    // a long-division bracket, a repeating decimal, algebra's division bar: left alone
    expect(readYoungHand("9)\\overline{144}", ARITHMETIC)).toBe("9)\\overline{144}");
    expect(readYoungHand("0.\\overline{3}", ARITHMETIC)).toBe("0.\\overline{3}");
    expect(readYoungHand("\\overline{2}", ANYWHERE)).toBe("\\overline{2}");
  });
});

describe("readVariants: what a messy read of a child's step may have been (only ever taken to find it right)", () => {
  it("a plus written high, her x read as a times sign, a side note behind a left arrow", () => {
    expect(readVariants("-5 x^{+} 20-6 x")).toContain("-5 x + 20-6 x");
    expect(readVariants("\\times=2")).toContain("x=2");
    expect(readVariants("3 x=14-2 \\Longleftarrow 4")).toContain("3 x=14-2");
  });

  it("her minus that the read dropped, only when her ink starts with one; all fixes together too", () => {
    expect(readVariants("5 x^{+} 20-6 x", true)).toEqual(["5 x + 20-6 x", "-5 x^{+} 20-6 x", "-5 x + 20-6 x"]);
    expect(readVariants("5 x+20-6 x")).toEqual([]);
    expect(readVariants("=5", true)).toEqual([]);
  });

  it("leaves alone what is meant: a product, an ion's charge, a right arrow between steps, a bare arrow", () => {
    expect(readVariants("3 \\times 4=12")).toEqual([]);
    expect(readVariants("\\mathrm{Na}^{+}")).toEqual([]);
    expect(readVariants("x^{2}+1")).toEqual([]);
    expect(readVariants("2 x=8 \\Rightarrow x=4")).toEqual([]);
    expect(readVariants("\\leftarrow 9")).toEqual([]);
  });

  it("a minus beside a 5 whose tail curls out under it is a minus; a plus, an equals, a 5's own top bar are not", () => {
    const stroke = (pts: Array<[number, number]>) => youngInk([pts.map(([x, y]) => ({ x, y }))])[0];
    // re-drawn: a short bar at mid height, then a 5 (stem, belly curling back left under the bar, top bar)
    const five = [stroke([[142, 14], [142, 40], [170, 42], [184, 60], [170, 78], [127, 74]]), stroke([[142, 11], [176, 11]])];
    const minus = stroke([[134, 40], [144, 40]]);
    expect(inkLeadsWithMinus([minus, ...five])).toBe(true);
    expect(inkLeadsWithMinus(five)).toBe(false);
    // a + (a stroke through the bar), an = (a bar under it)
    expect(inkLeadsWithMinus([minus, stroke([[139, 32], [139, 48]]), ...five])).toBe(false);
    expect(inkLeadsWithMinus([minus, stroke([[134, 50], [144, 50]]), ...five])).toBe(false);
  });

  it("a minus in the ink is hers only right before the first glyph", () => {
    const ink = youngInk(youngLine("-5", 200, 100));
    expect(inkLeadsWithMinus(ink)).toBe(true);
    const far = ink.map((s, k) => (k === 0 ? { ...s, bounds: { ...s.bounds, x: s.bounds.x - 300 } } : s));
    expect(inkLeadsWithMinus(far)).toBe(false);
    expect(inkLeadsWithMinus(youngInk(youngLine("5", 200, 100)))).toBe(false);
  });
});

describe("readVariants: a number the page knows, misread (v1.0, the Training Center's messy hand)", () => {
  it("one look-alike digit of a number on the line above or in the problem is put back", () => {
    // `8 + 1 = 9` under `2^{3} = 8`, read `0+1=9`
    expect(readVariants("0+1=9", false, ["2^{3}=8", "2^{3}+1"])).toContain("8+1=9");
    // the problem's 2.75 read without its point
    expect(readVariants("5.60-275=2.85", false, ["5.6 - 2.75"])).toContain("5.60-2.75=2.85");
  });

  it("only a number the page knows, only a look-alike, one digit, one number at a time", () => {
    // no 8 anywhere on the page: nothing to put back
    expect(readVariants("0+1=9", false, ["2^{3}+1"])).toEqual([]);
    // 2 for 5 is no look-alike
    expect(readVariants("2+1=9", false, ["8"])).toEqual([]);
    // two digits off is no misread of it
    expect(readVariants("40+1=41", false, ["88"])).toEqual([]);
    // a known number as read stays
    expect(readVariants("8+1=9", false, ["8"])).toEqual([]);
    // never the step's result: `x = 6` for `5x - 4 = 21` is her slip, though 5 is on the page
    expect(readVariants("x=6", false, ["5x-4=21"])).toEqual([]);
    expect(readVariants("\\div 0", false, ["8"])).toEqual([]);
  });
});

describe("v1.0: junk after a line a child wrote", () => {
  it("dots after an answer (a jaggy mouse's taps) are no part of it, when the number alone is right", () => {
    expect(misreadVariants("73 . \\cdot")).toEqual(["73"]);
    expect(misreadVariants("= 73 \\cdots")).toEqual(["= 73"]);
    expect(misreadVariants("73")).toEqual([]);
  });

  it("a side note behind a left arrow is no part of the line, when the rest is still a relation", () => {
    expect(readYoungHand("3 x=12-4 \\Longleftarrow 8", { arithmetic: false })).toBe("3 x=12-4");
    expect(readYoungHand("3 x=12-4 \\leftarrow", { arithmetic: false })).toBe("3 x=12-4");
    // nothing but the note's own relation-less side: left as read
    expect(readYoungHand("12-4 \\Longleftarrow 8", { arithmetic: false })).toBe("12-4 \\Longleftarrow 8");
  });
});

describe("the same line, however the reader spells it (made-up sums)", () => {
  let engine: LiveEngine;
  beforeAll(async () => {
    engine = await getEngine();
  });
  const judged = (problem: string, read: string, above: string[] = []) => {
    const original = engine.analyzeLine(problem, { mode: "feedback" });
    const latex = readYoungHand(read, { arithmetic: !/[a-zA-Z]/.test(problem.replace(/\\(?:frac|times|div|cdot)/g, "")), rightAnswer: rightAnswerTo(engine, [problem]) });
    return judgeLineOf({ latex, problem: [problem], above, context: { original, previous: original } }).verdict;
  };

  it("thin spaces round an answer's `=` are spaces: a right answer is never a mismatch", () => {
    for (const read of ["= 53", "\\,=\\, 53", "\\, = 53", "=\\,53", "\\;=\\;53", "\\ = 53"]) expect(judged("7 \\times 7 + 4", read), read).toBe("ok");
    expect(judged("7 \\times 7 + 4", "\\,=\\, 52")).toBe("mismatch");
    expect(tidyReaderLatex("1\\,250 + 3")).toBe("1250 + 3");
    expect(tidyReaderLatex("\\begin{array}{r} 12 \\\\ 30 \\end{array}")).toBe("\\begin{array}{r} 12 \\\\ 30 \\end{array}");
  });

  it("one row read as an array is that row", () => {
    expect(readYoungHand("\\begin{array}{l} x=6 \\end{array}", ANYWHERE)).toBe("x=6");
    expect(readYoungHand("\\begin{aligned} 2 x &=12 \\end{aligned}", ANYWHERE)).toBe("2 x =12");
    // two rows stay two rows
    const rows = "\\begin{array}{l} 2 x=12 \\\\ x=6 \\end{array}";
    expect(readYoungHand(rows, ANYWHERE)).toBe(rows);
  });

  it("`\\frac36` is `\\frac{3}{6}`", () => {
    expect(judged("\\frac{1}{3} + \\frac{1}{6}", "\\frac36")).toBe(judged("\\frac{1}{3} + \\frac{1}{6}", "\\frac{3}{6}"));
    expect(tidyReaderLatex("\\dfrac47 + 1")).toBe("\\dfrac{4}{7} + 1");
  });

  it("a fraction misread is taken for the right answer it can only have been — never for a wrong one", () => {
    const problem = ["1\\frac{1}{4} + 3\\frac{1}{2}"];
    const ctx = { arithmetic: true, rightAnswer: rightAnswerTo(engine, problem), mixed: mixedNumberInPlay(problem) };
    // a mixed number's whole run into its fraction, or written with a slash
    expect(readYoungHand("43/4", ctx)).toBe("4\\frac{3}{4}");
    expect(readYoungHand("\\frac{43}{4}", ctx)).toBe("4\\frac{3}{4}");
    expect(readYoungHand("4 3/4", ctx)).toBe("4\\frac{3}{4}");
    // a wrong answer stays as it was read
    expect(readYoungHand("42/4", ctx)).toBe("42/4");
    expect(readYoungHand("4 2/4", ctx)).toBe("4 2/4");
    // a stacked fraction read as two rows, its bar a rule or a minus; a letter for a digit
    const half = { arithmetic: true, rightAnswer: rightAnswerTo(engine, ["\\frac{1}{4} + \\frac{3}{8}"]) };
    expect(readYoungHand("\\begin{array}{c} 5 \\\\ \\hline 8 \\end{array}", half)).toBe("\\frac{5}{8}");
    expect(readYoungHand("\\begin{array}{c} 5 \\\\ - \\\\ 8 \\end{array}", half)).toBe("\\frac{5}{8}");
    expect(readYoungHand("\\frac{S}{8}", half)).toBe("\\frac{5}{8}");
    expect(readYoungHand("\\begin{array}{c} 3 \\\\ \\hline 8 \\end{array}", half)).toBe("\\begin{array}{c} 3 \\\\ \\hline 8 \\end{array}");
    expect(misreadVariants("\\begin{array}{l} 5 \\\\ 8 \\end{array}")).toEqual([]);
  });

  it("a fraction whose top runs on is a squashed mixed number only where mixed numbers are in play", () => {
    const read = (problem: string[], latex: string, above: string[] = []) =>
      readYoungHand(latex, { arithmetic: true, rightAnswer: rightAnswerTo(engine, problem), mixed: mixedNumberInPlay(problem, above) });
    // in play: the problem shows one, is a lone improper fraction or a division that does not go, or her lines above use one
    expect(read(["2\\frac{1}{3} + 3\\frac{1}{3}"], "52/3")).toBe("5\\frac{2}{3}");
    expect(read(["\\frac{17}{3}"], "\\frac{52}{3}")).toBe("5\\frac{2}{3}");
    expect(read(["17 \\div 3"], "52/3")).toBe("5\\frac{2}{3}");
    expect(read(["\\frac{7}{3} + \\frac{10}{3}"], "52/3", ["2\\frac{1}{3} + 3\\frac{1}{3}"])).toBe("5\\frac{2}{3}");
    // not in play: improper fractions throughout, or decimals. 52/3 may be her own wrong improper
    // fraction (whole and top run together), so it stays as read for the "?" — never a tick
    expect(read(["\\frac{7}{3} + \\frac{10}{3}"], "52/3")).toBe("52/3");
    expect(read(["\\frac{7}{3} + \\frac{10}{3}"], "\\frac{52}{3}")).toBe("\\frac{52}{3}");
    expect(read(["\\frac{7}{3} + \\frac{10}{3}"], "52/3", ["\\frac{7}{3} + \\frac{10}{3} = \\frac{17}{3}"])).toBe("52/3");
    expect(read(["18 \\div 3"], "52/3")).toBe("52/3");
    expect(mixedNumberInPlay(["2.5 + 1.25"])).toBe(false);
    expect(mixedNumberInPlay(["\\frac{6}{3}"])).toBe(false);
    // a slash mixed number is written apart, so it is no squash: taken anywhere it is right
    expect(read(["\\frac{7}{3} + \\frac{10}{3}"], "5 2/3")).toBe("5\\frac{2}{3}");
  });

  it("the iPad's read passes her lines above; a squash under improper fractions is asked about, never ticked or ringed", () => {
    const problem = ["\\frac{7}{3} + \\frac{10}{3}"];
    const mark = (latex: string, above: string[]) => {
      const read = youngReadOf({ latex, problem, above }).latex;
      const a = judgeLineOf({ latex: read, problem, above });
      return `${a.verdict}${a.misreadLikely ? "?" : ""}`;
    };
    expect(mark("52/3", [])).toBe("mismatch?");
    expect(mark("\\frac{52}{3}", [])).toBe("mismatch?");
    expect(mark("52/3", ["2\\frac{1}{3} + 3\\frac{1}{3}"])).toBe("ok");
    // a wrong improper fraction that no split makes right is a slip as before
    expect(mark("\\frac{16}{3}", [])).toBe("mismatch");
  });
});
