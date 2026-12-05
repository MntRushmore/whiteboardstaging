import AgathonBrain
import Foundation

/// Whether two reads of a line say the same maths, and whether an on-device read is sure enough to be
/// the line's reading on its own (docs/ONDEVICE-READER.md).
///
/// Two readers spell the same maths differently (`3 x=15` and `3x = 15`, `x^{2}` and `x^2`, `\cdot`
/// and `\times`, `\left(`), so agreement is never string equality: the reads agree when they are the
/// same as written (the server's `sameRead`, src/lib/live/sameRead.ts) or the same once the engine has
/// parsed them (its `math`, the brain's normal form of the line). A disagreement is never a reason to
/// ring: the tutor asks instead ("Is this right?").
public enum OnDeviceAgreement {
    /// A read reduced to how it is written (src/lib/live/sameRead.ts, `flatRead`, line for line).
    public static func flatRead(_ latex: String) -> String {
        var s = latex
        func re(_ pattern: String, _ with: String) {
            s = s.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
        }
        // a read wrapped in text mode is its text
        re(#"\\(?:text|mathrm|textrm|mbox|operatorname)\s*\{([^{}]*)\}"#, "$1")
        re(#"\\left|\\right|\\displaystyle"#, "")
        // spacing commands
        re(#"\\[,;:! ]|\\quad|\\qquad"#, "")
        // one product sign, the relations spelt alike
        re(#"\\cdot(?![a-zA-Z])"#, "\\\\times")
        re(#"\\leq(?![a-zA-Z])"#, "\\\\le")
        re(#"\\geq(?![a-zA-Z])"#, "\\\\ge")
        re(#"\\neq(?![a-zA-Z])"#, "\\\\ne")
        re(#"\\rightarrow(?![a-zA-Z])"#, "\\\\to")
        re(#"\s+"#, "")
        // braces round one token: `x^{2}` is `x^2`
        for _ in 0..<4 {
            let next = s.replacingOccurrences(of: #"([_^])\{([A-Za-z0-9])\}"#, with: "$1$2", options: .regularExpression)
            if next == s { break }
            s = next
        }
        // a full stop at the end is the kid's, not the maths
        if s.hasSuffix(".") { s.removeLast() }
        return s
    }

    /// The same as written. An empty read agrees with nothing.
    public static func sameRead(_ a: String, _ b: String) -> Bool {
        let fa = flatRead(a)
        return !fa.isEmpty && fa == flatRead(b)
    }

    /// The same maths: as written, or as the engine parses them (the same kind of line and the same
    /// normal form, `LineAnalysis.math`). Unparsed lines agree only as written.
    public static func agree(_ a: String, _ b: String, brain: Brain) async -> Bool {
        if sameRead(a, b) { return true }
        if TrainingJudge.sameMaths(a, b) && !TrainingJudge.flat(a).isEmpty { return true }
        guard let x = try? await brain.analyzeLine(a, context: AnalyzeContext(mode: .answer)),
              let y = try? await brain.analyzeLine(b, context: AnalyzeContext(mode: .answer)),
              x.kind != "unknown", x.kind != "text", !x.math.isEmpty else { return false }
        return x.kind == y.kind && x.math == y.math
    }

    // MARK: - sure

    /// LaTeX commands a K–8 or Algebra line is written with. A read with any other (`\int`, `\sum`,
    /// `\Sigma`, `\prime`, an array) is not sure: Mathpix reads it.
    static let allowedCommands: Set<String> = [
        "times", "div", "cdot", "frac", "dfrac", "sqrt", "le", "ge", "leq", "geq", "lt", "gt", "ne", "neq",
        "pi", "left", "right", "pm", "circ", "degree", "%", "{", "}",
    ]

    /// The read's LaTeX keeps to what a K–8 or Algebra line is written with (digits, single letters,
    /// the usual operators and `allowedCommands`).
    public static func plainMaths(_ latex: String) -> Bool {
        let s = latex.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty, s.count <= 120 else { return false }
        var i = s.startIndex
        while i < s.endIndex {
            let c = s[i]
            if c == "\\" {
                var j = s.index(after: i)
                guard j < s.endIndex else { return false }
                if s[j].isLetter {
                    while j < s.endIndex && s[j].isLetter { j = s.index(after: j) }
                } else {
                    j = s.index(after: j)
                }
                let name = String(s[s.index(after: i)..<j])
                // spacing is harmless
                if ![",", ";", ":", "!", " "].contains(name) && !allowedCommands.contains(name) { return false }
                i = j
                continue
            }
            guard c.isNumber || c.isLetter || " +-=<>()[].,/^_{}|!%:".contains(c) else { return false }
            i = s.index(after: i)
        }
        return true
    }

    /// An on-device read the tutor may take on its own: plain K–8 / Algebra maths the engine can read
    /// (a relation, an expression, a bare answer), with the reader's own confidence high when it gives
    /// one. Anything else goes to Mathpix (`OnDeviceServices`).
    public static func sure(_ read: OnDeviceRead, brain: Brain) async -> Bool {
        let latex = read.latex.trimmingCharacters(in: .whitespaces)
        guard plainMaths(latex) else { return false }
        if let c = read.confidence, c < 0.9 { return false }
        let body = latex.replacingOccurrences(of: #"=\s*$"#, with: "", options: .regularExpression)
        if SolveSteps.isBareAnswer(body) { return true }
        guard let a = try? await brain.analyzeLine(body, context: AnalyzeContext(mode: .answer)) else { return false }
        return a.kind != "unknown" && a.kind != "text"
    }
}
