import { beforeAll, describe, expect, it } from "vitest";
import type { LiveEngine } from "../../contracts";
import { getEngine } from "..";
import { bracketLine, isArithmetic, isStackRead, judgeColumn, judgeLine } from "../columnWork";

/**
 * A line judged in its column (`engine/columnWork.ts`): the rules `LiveLoop.analyze` marks a line by,
 * pure — against the last right line above it, or in arithmetic against the problem, as a young
 * student's working (`LiveEngine.judgeWork`).
 */

let engine: LiveEngine;
beforeAll(async () => {
  engine = await getEngine();
}, 60_000);

const marks = (column: { problem?: string[]; lines: string[] }) =>
  judgeColumn(engine, column).map((a) => (a ? `${a.verdict}${a.solved ? "+solved" : ""}${a.carried ? "+carried" : ""}` : null));

describe("which problems are arithmetic", () => {
  it.each([
    ["18 \\times 7", true],
    ["\\frac{1}{2} + \\frac{1}{3}", true],
    ["8 x 7 = 56", true],
    ["3 R 2", true],
    ["17 \\div 5 = 3 \\text { R } 2", true],
    ["9 \\longdiv { 144 }", true],
    ["\\begin{array}{r} 16 \\\\ 9 \\longdiv { 144 } \\end{array}", true],
    ["2x + 3 = 11", false],
    ["3x = 15", false],
    // the K–8 forms the chat writes: money, a percent, thousands, an exact root, a GCF or LCM
    ["\\$3.25 + \\$1.50", true],
    ["25\\% \\times 80", true],
    ["1{,}234 + 567", true],
    ["\\sqrt{16}", true],
    ["3^{2} + \\sqrt{16}", true],
    ["\\gcd(12, 18)", true],
    ["\\operatorname{lcm}(4, 6)", true],
    // a root that is not whole is no arithmetic a young student finishes with a number
    ["\\sqrt{50}", false],
    ["\\sqrt{x}", false],
    ["\\gcd(x, 4)", false],
    ["x", false],
  ])("%s: %s", (latex, want) => {
    expect(isArithmetic(latex)).toBe(want);
  });

  it("a block of rows with a rule is a stacked read; a line is not", () => {
    expect(isStackRead("\\begin{array}{r} 286 \\\\ +680 \\\\ \\hline 966 \\end{array}")).toBe(true);
    expect(isStackRead("\\begin{array}{r} 16 \\\\ 9 \\longdiv { 144 } \\end{array}")).toBe(false);
    expect(isStackRead("286 + 680 = 966")).toBe(false);
  });
});

describe("a system the tutor posed: its working judged at its solution", () => {
  const problem = ["y = 2x + 1", "3x + y = 11"];
  it("the substitution, the steps, x and then y: ticked, solved only once y is found", () => {
    expect(marks({ problem, lines: ["3x + 2x + 1 = 11", "5x = 10", "x = 2", "y = 5"] })).toEqual(["ok", "ok", "ok", "ok+solved"]);
  });
  it("a slip in the substitution's arithmetic is ringed", () => {
    expect(marks({ problem, lines: ["3x + 2x + 1 = 11", "5x = 12"] })).toEqual(["ok", "mismatch"]);
  });
  it("a wrong y after a right x is ringed; an isolated letter is a right step", () => {
    expect(marks({ problem, lines: ["x = 2", "y = 4"] })[1]).toBe("mismatch");
    expect(marks({ problem: ["x + y = 18", "x - y = 4"], lines: ["y = 18 - x", "x - (18 - x) = 4", "2x = 22", "x = 11", "y = 7"] })).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok+solved",
    ]);
  });
  it("under a slip it only ticks: the wrong x carried on from `5x = 12` is not ringed again", () => {
    expect(marks({ problem, lines: ["3x + 2x + 1 = 11", "5x = 12", "x = \\frac{12}{5}"] })[2]).not.toBe("mismatch");
  });
  it("a problem that asks for one letter (`x = ?`) is solved by it alone", () => {
    expect(marks({ problem: ["x + y = 18", "x - y = 4", "x = ?"], lines: ["2x = 22", "x = 11"] })).toEqual(["ok", "ok+solved"]);
  });
  it("a value the problem gives (`y = 9`) is part of the system", () => {
    expect(marks({ problem: ["x + y = 18", "y = 9"], lines: ["x + 9 = 18", "x = 9"] })).toEqual(["ok", "ok+solved"]);
    expect(marks({ problem: ["x + y = 18", "y = 9"], lines: ["x + 9 = 18", "x = 7"] })[1]).toBe("mismatch");
  });
  it("elimination: the equations added, then each letter", () => {
    expect(marks({ problem: ["x + y = 10", "x - y = 2"], lines: ["2x = 12", "x = 6", "y = 4"] })).toEqual(["ok", "ok", "ok+solved"]);
  });
  it("not a system: one relation, an inequality, or a letter the system does not have", () => {
    expect(marks({ problem: ["y = 2x + 1"], lines: ["y = 5"] })[0]).not.toBe("mismatch");
    expect(marks({ problem: ["x + y > 3", "x - y = 1"], lines: ["x = 9"] })[0]).not.toBe("mismatch");
    expect(marks({ problem, lines: ["z = 4"] })[0]).not.toBe("mismatch");
  });
});

describe("a single closed value under a closed expression (the harder-work bench)", () => {
  it("is the claim of its value: `25\\sqrt{2}` under `\\sqrt{25 \\times 2}` is ringed, `5\\sqrt{2}` ticked", () => {
    expect(marks({ lines: ["\\sqrt{50}", "\\sqrt{25 \\times 2}", "25\\sqrt{2}"] })[2]).toBe("mismatch");
    expect(marks({ lines: ["\\sqrt{50}", "\\sqrt{25 \\times 2}", "5\\sqrt{2}"] })[2]).toMatch(/^ok/);
    expect(marks({ lines: ["\\sqrt{12}", "3\\sqrt{2}"] })[1]).toBe("mismatch");
    expect(marks({ lines: ["\\pi \\times 3", "3\\pi"] })[1]).toMatch(/^ok/);
  });
  it("…but under a sum a lone surd is a term simplified, not the value claimed (`\\sqrt{18} + \\sqrt{8}`)", () => {
    expect(marks({ lines: ["\\sqrt{18} + \\sqrt{8}", "3\\sqrt{2}", "2\\sqrt{2}", "5\\sqrt{2}"] }).slice(1)).not.toContain("mismatch");
    expect(marks({ problem: ["\\sqrt{18} + \\sqrt{8}"], lines: ["3\\sqrt{2}", "2\\sqrt{2}", "5\\sqrt{2}"] })).not.toContain("mismatch");
  });
  it("…but a lone factor or a side calculation is not a claim", () => {
    expect(marks({ lines: ["\\sqrt{50}", "\\sqrt{2}"] })[1]).toBe("none");
    expect(marks({ lines: ["\\sqrt{50}", "25 \\times 2"] })[1]).not.toBe("mismatch");
  });
});

describe("a young student's column, judged against the problem", () => {
  it("18 × 7 in side calculations: ticks, and solved only by the answer", () => {
    expect(marks({ problem: ["18 \\times 7"], lines: ["10 \\times 7 = 70", "8 \\times 7 = 56", "70 + 56 = 126"] })).toEqual(["ok", "ok", "ok+solved"]);
  });

  it("…the same column on the older rule (an engine with no young-work judge): every true line 'solved', the partials ringed", () => {
    const older: LiveEngine = { ...engine, judgeWork: undefined };
    const col = (lines: string[]) => judgeColumn(older, { problem: ["18 \\times 7"], lines }).map((a) => `${a?.verdict}${a?.solved ? "+solved" : ""}`);
    expect(col(["10 \\times 7 = 70"])).toEqual(["ok+solved"]);
    expect(col(["70"])).toEqual(["mismatch"]);
  });

  it("the answer after side calculations is judged against the problem, not the line above", () => {
    const [, , last] = judgeColumn(engine, { problem: ["144 \\div 9"], lines: ["9 \\times 16 = 144", "9 \\times 10 = 90", "16"] });
    expect(last).toMatchObject({ verdict: "ok", solved: true, bareAnswer: true, kind: "expression" });
  });

  it("the student's own first line is the problem", () => {
    expect(marks({ lines: ["18 \\times 7", "70", "56", "126"] })).toEqual(["none", "none", "none", "ok+solved"]);
    // a first line that is a whole sum is its own problem and answer, as before
    expect(marks({ lines: ["36 + 2 = 38"] })).toEqual(["ok+solved"]);
  });

  it("a line on the problem's row that writes its end again: its answer is judged (`3 = 7` after `4 +`)", () => {
    const ctx = { previous: engine.analyzeLine("4+3", { mode: "feedback" }), mode: "feedback" as const };
    expect(judgeLine(engine, "3 = 7", { ctx, arithmetic: ["4+3"], above: [], beside: "= 7" })).toMatchObject({ verdict: "ok", solved: true, bareAnswer: true });
    expect(judgeLine(engine, "3 = 8", { ctx, arithmetic: ["4+3"], above: [], beside: "= 8" })).toMatchObject({ verdict: "mismatch", bareAnswer: true });
  });

  it("a long-division bracket read as a block: its quotient judged, a ring only on a read the board is sure of", () => {
    const wrong = "\\begin{array}{r} 14 \\\\ 9 \\longdiv { 144 } \\\\ \\underline{9} \\\\ 54 \\end{array}";
    expect(bracketLine(engine, wrong, ["144 \\div 9"], true, "feedback").verdict).toBe("mismatch");
    expect(bracketLine(engine, wrong, ["144 \\div 9"], false, "feedback").verdict).toBe("unknown");
    // a block that is no bracket stays quiet
    expect(bracketLine(engine, "\\begin{array}{r} 1 \\\\ 2 \\\\ \\hline 3 \\end{array}", null, true, "feedback").verdict).toBe("unknown");
  });

  it("stacked sums and long multiplication in a column are worked on their own", () => {
    expect(marks({ lines: ["\\begin{array}{r} 46 \\\\ \\times 23 \\\\ \\hline 138 \\\\ 920 \\\\ \\hline 1058 \\end{array}"] })).toEqual(["ok+solved"]);
    expect(marks({ lines: ["\\begin{array}{r} 46 \\\\ \\times 23 \\\\ \\hline 138 \\end{array}"] })).toEqual(["none"]);
  });
});

describe("the engine's own rule for a claimed decimal (`= 5.25` under a line)", () => {
  const claim = (above: string, line: string) => engine.analyzeLine(line, { previous: engine.analyzeLine(above, { mode: "feedback" }), mode: "feedback" }).verdict;

  it("a decimal that is not the value, even rounded to its places, is ringed", () => {
    expect(claim("3.45 + 2.8", "= 5.25")).toBe("mismatch");
    expect(claim("5.6 - 2.75", "= 2.95")).toBe("mismatch");
    expect(claim("5.4 \\times 0.1", "= 5.04")).toBe("mismatch");
    expect(claim("\\sqrt{50}", "= 8.07")).toBe("mismatch");
  });

  it("the value rounded is the calculator's rounding, never ringed; the value itself is ticked", () => {
    expect(claim("\\sqrt{50}", "= 7.07")).not.toBe("mismatch");
    expect(claim("\\sqrt{50}", "= 7.1")).not.toBe("mismatch");
    expect(claim("3.45 + 2.8", "= 6.25")).toBe("ok");
    expect(claim("1.2 \\times 3", "= 3.6")).toBe("ok");
  });
});

describe("the K–8 forms the chat writes, judged as numbers", () => {
  it("money, a percent, thousands, an exact root, a GCF: the answer alone solves it, a wrong one is ringed", () => {
    expect(marks({ problem: ["\\$3.25 + \\$1.50"], lines: ["4.75"] })).toEqual(["ok+solved"]);
    expect(marks({ problem: ["\\$3.25 + \\$1.50"], lines: ["\\$4.85"] })).toEqual(["mismatch"]);
    expect(marks({ problem: ["25\\% \\times 80"], lines: ["20"] })).toEqual(["ok+solved"]);
    // the percent copied down is a wrong answer; a quarter of 80 is a step
    expect(marks({ problem: ["25\\% \\times 80"], lines: ["25"] })).toEqual(["mismatch"]);
    expect(marks({ problem: ["25\\% \\times 80"], lines: ["80 \\div 4 = 20"] })).toEqual(["ok+solved"]);
    expect(marks({ problem: ["1{,}234 + 567"], lines: ["1{,}801"] })).toEqual(["ok+solved"]);
    // each root a step on the way, unmarked; the sum the answer
    expect(marks({ problem: ["3^{2} + \\sqrt{16}"], lines: ["9", "4", "13"] })).toEqual(["none", "none", "ok+solved"]);
    expect(marks({ problem: ["\\gcd(12, 18)"], lines: ["3"] })).toEqual(["mismatch"]);
    expect(marks({ problem: ["\\gcd(12, 18)"], lines: ["6"] })).toEqual(["ok+solved"]);
  });

  it("under a line asking for its value at the column's givens: a lone number is that value; the `3` of `x =` read apart is not", () => {
    const previous = engine.analyzeLine("2x + 5 =", { mode: "feedback", givens: { x: "3" } });
    expect(previous.substituted).toBeTruthy();
    const ctx = { previous, mode: "feedback" as const };
    expect(judgeLine(engine, "11", { ctx, arithmetic: null, above: [] })).toMatchObject({ verdict: "ok", solved: true, bareAnswer: true });
    expect(judgeLine(engine, "13", { ctx, arithmetic: null, above: [] })).toMatchObject({ verdict: "mismatch", bareAnswer: true });
    expect(judgeLine(engine, "6 + 5 = 11", { ctx, arithmetic: null, above: [] })).toMatchObject({ verdict: "ok", solved: true });
    expect(judgeLine(engine, "3", { ctx, arithmetic: null, above: [], given: true }).verdict).not.toBe("mismatch");
  });
});

describe("algebra keeps its rules", () => {
  it("a slip is ringed, the step carried on from it is not ringed again, the fix is ticked", () => {
    expect(marks({ lines: ["3x - 5 = 10", "3x = 5", "x = \\frac{5}{3}", "3x = 15", "x = 5"] })).toEqual(["none", "mismatch", "none+carried", "ok", "ok+solved"]);
  });

  it("under one of the tutor's problems", () => {
    expect(marks({ problem: ["2x + 3 = 11"], lines: ["2x = 8", "x = 4"] })).toEqual(["ok", "ok+solved"]);
  });

  // the real-ink bench's oracle run (perfect reads): right answers ticked, but the page never solved,
  // or no tick at all
  it("y in terms of x in simplest form answers a line in x and y the tutor posed — not a step of a system, nor her own", () => {
    expect(marks({ problem: ["y - 5 = 2(x + 2)"], lines: ["y - 5 = 2x + 4", "y = 2x + 9"] })).toEqual(["ok", "ok+solved"]);
    expect(marks({ problem: ["y - 5 = 2(x + 2)"], lines: ["y = 2x + 4 + 5"] })).toEqual(["ok"]);
    expect(marks({ problem: ["x + y = 10", "x - y = 2"], lines: ["y = 10 - x"] })).not.toContain("ok+solved");
    expect(marks({ lines: ["x + y = 10", "y = 10 - x"] })).not.toContain("ok+solved");
  });

  it("an angle alone under an equation in one letter is its value", () => {
    expect(marks({ problem: ["x + 41^{\\circ} = 90^{\\circ}"], lines: ["49^{\\circ}"] })).toEqual(["ok+solved"]);
    // a wrong one may be a side sum: never ringed
    expect(marks({ problem: ["x + 41^{\\circ} = 90^{\\circ}"], lines: ["50^{\\circ}"] })).not.toContain("mismatch");
  });

  it("the derivative the tutor asked for, ticked; a different one is a slip", () => {
    expect(marks({ problem: ["\\frac{d}{dx}(x^{4} + 5x)"], lines: ["4x^{3} + 5"] })).toEqual(["ok+solved"]);
    expect(marks({ problem: ["\\frac{d}{dx}(x^{4} + 5x)"], lines: ["4x^{3} + 5x"] })).toEqual(["mismatch"]);
  });
});
