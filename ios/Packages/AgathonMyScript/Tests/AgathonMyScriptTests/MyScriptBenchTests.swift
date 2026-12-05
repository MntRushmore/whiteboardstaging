import AgathonBrain
import AgathonLive
import CryptoKit
import Foundation
import Testing
@testable import AgathonMyScript

/// MyScript on the REAL-INK corpus (docs/REAL-INK-BENCH.md; docs/ONDEVICE-READER.md): children's own
/// handwriting, kept OUTSIDE every repo (the repo is public). Skipped unless AGATHON_REALINK=1 and the
/// licence is given; run it through scripts/ios-myscript-bench.sh. Nothing it reads or writes may enter
/// the repo: its outputs go to OUT, inside the corpus folder, and it prints only totals.
///
/// For every labeled line: its strokes, in writing order with the kid's own pauses, go one by one into a
/// line recognizer (as the board feeds it), each read timed; the last read is MyScript's. The same ink
/// as the board's recognizer payload is looked up in the cached Mathpix reads, and both are judged
/// against the hand label (`TrainingJudge.sameMaths`, the bench's judge) and against each other
/// (`OnDeviceAgreement`, the app's). Then every payload the replay can meet (each line's prefixes, every
/// cached Mathpix read) is read in one go and written to OUT/myscript-reads.json: the reads the real-ink
/// replay (`RealInkBenchTests`, ONDEVICE=first|shadow) serves from, without the SDK in AgathonLive's tests.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["AGATHON_REALINK"] == "1"
                && ProcessInfo.processInfo.environment["AGATHON_MYSCRIPT_CERT"] != nil, "AGATHON_REALINK=1 and the licence (scripts/ios-myscript-bench.sh)"),
       .serialized)
struct MyScriptBenchTests {
    struct Case: Decodable {
        struct Line: Decodable { var latex: String; var expect: String }
        struct Stroke: Decodable { var x: [Double]; var y: [Double]; var dt: Double; var dur: Double; var line: Int }
        var id: String
        var lines: [Line]
        var strokes: [Stroke]
    }

    struct CachedRead: Decodable {
        var x: [[Double]]
        var y: [[Double]]
        var latex: String?
    }

    struct MathpixCache: Decodable { var reads: [CachedRead] }

    /// A read for the replay, by payload key.
    struct ReplayRead: Codable { var latex: String; var ms: Double }

    /// One labeled line's outcome (private: it names what a kid wrote).
    struct LineOutcome: Codable {
        var caseId: String
        var line: Int
        var label: String
        var myscript: String
        var mathpix: String?
        var myscriptRight: Bool
        var mathpixRight: Bool?
        var payloadRead: String?
        var payloadRight: Bool?
        var agree: Bool?
        var sure: Bool
        var strokes: Int
        var perStrokeMs: [Double]
        var penUpMs: Double
    }

    /// The bench's page units on the glass (TestBoard's fit zoom 0.74).
    static let mmPerUnit = OnDeviceTiming.mmPerPoint * 0.74

    static func key(_ x: [[Double]], _ y: [[Double]]) -> String {
        let data = (try? JSONEncoder().encode([x, y])) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    @Test func realInk() async throws {
        let env = ProcessInfo.processInfo.environment
        let label = env["AGATHON_BENCH_LABEL"] ?? "myscript"
        let out = URL(fileURLWithPath: try #require(env["AGATHON_BENCH_OUT"], "AGATHON_BENCH_OUT"))
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        guard let casesData = try? Data(contentsOf: URL(fileURLWithPath: try #require(env["AGATHON_REALINK_CASES"]))) else {
            Issue.record("no corpus: the bench needs the private corpus (never in the repo)")
            return
        }
        let cases = try JSONDecoder().decode([Case].self, from: casesData)
        // extra engine configuration to try (`KEY=VALUE;KEY=VALUE`)
        var extra: [String: String] = [:]
        for pair in (env["AGATHON_MYSCRIPT_EXTRA"] ?? "").split(separator: ";") {
            let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
            if kv.count == 2 { extra[kv[0]] = kv[1] }
        }
        let reader = try #require(MyScriptReaderTests.licensed(extra: extra), "the licence or the assets are missing")
        var mathpix: [String: String] = [:]
        var cacheReads: [CachedRead] = []
        if let path = env["AGATHON_BENCH_CACHE"], let data = try? Data(contentsOf: URL(fileURLWithPath: path)) {
            cacheReads = try JSONDecoder().decode(MathpixCache.self, from: data).reads
            for r in cacheReads { if let l = r.latex { mathpix[Self.key(r.x, r.y)] = l } }
        }
        let brain = Brain()
        try await brain.load()
        print("MYSCRIPT \(label): \(cases.count) cases, \(cases.map(\.lines.count).reduce(0, +)) lines, \(mathpix.count) cached Mathpix reads, extra \(extra.keys.sorted())")

        var replay: [String: ReplayRead] = [:]
        func replayRead(_ x: [[Double]], _ y: [[Double]]) async {
            let k = Self.key(x, y)
            guard replay[k] == nil else { return }
            let strokes = zip(x, y).enumerated().map { OnDeviceStroke(id: "p\($0.offset)", x: $0.element.0, y: $0.element.1) }
            if let r = await reader.read(strokes, mmPerUnit: OnDeviceTiming.payloadMmPerUnit) { replay[k] = ReplayRead(latex: r.latex, ms: r.ms) }
        }

        var outcomes: [LineOutcome] = []
        for (ci, c) in cases.enumerated() {
            // the kid's timeline: each stroke's pen-down after its pause, its points across its duration
            var clock = 1_760_000_000_000.0
            var timed: [(stroke: Case.Stroke, ink: OnDeviceStroke)] = []
            for (k, s) in c.strokes.enumerated() {
                clock += max(0, min(s.dt, 5_000))
                let n = max(1, s.x.count - 1)
                let dur = max(1, min(s.dur, 5_000))
                let t = (0..<s.x.count).map { clock + dur * Double($0) / Double(n) }
                clock += dur
                timed.append((s, OnDeviceStroke(id: "\(c.id)-\(k)", x: s.x, y: s.y, t: t)))
            }
            for (k, written) in c.lines.enumerated() {
                let mine = timed.filter { $0.stroke.line == k }.map(\.ink)
                guard !mine.isEmpty else { continue }
                // stroke by stroke, as the board feeds it
                guard let line = reader.beginLine(mmPerUnit: Self.mmPerUnit) else {
                    Issue.record("no recognizer: \(reader.failure ?? "?")")
                    return
                }
                var perStroke: [Double] = []
                var last: OnDeviceRead?
                for s in mine {
                    line.add(s)
                    last = await line.read()
                    perStroke.append(last?.ms ?? -1)
                }
                line.end()
                let read = last?.latex ?? ""
                // the board's payload of the whole line, and of each prefix (an early read's), for the replay
                let brainStrokes = mine.map { BrainStroke(id: $0.id, x: $0.x, y: $0.y) }
                var whole: RecognizerPayload?
                for p in 1...brainStrokes.count {
                    guard let payload = try? await brain.recognizerPayload(Array(brainStrokes.prefix(p))) else { continue }
                    await replayRead(payload.strokes.x, payload.strokes.y)
                    if p == brainStrokes.count { whole = payload }
                }
                let wholeKey = whole.map { Self.key($0.strokes.x, $0.strokes.y) }
                let mp = wholeKey.flatMap { mathpix[$0] }
                let payloadRead = wholeKey.flatMap { replay[$0]?.latex }
                let agree: Bool? = mp == nil ? nil : await OnDeviceAgreement.agree(read, mp!, brain: brain)
                let sure = await OnDeviceAgreement.sure(OnDeviceRead(latex: read), brain: brain)
                outcomes.append(LineOutcome(caseId: c.id, line: k, label: written.latex, myscript: read, mathpix: mp,
                                            myscriptRight: TrainingJudge.sameMaths(read, written.latex),
                                            mathpixRight: mp.map { TrainingJudge.sameMaths($0, written.latex) },
                                            payloadRead: payloadRead, payloadRight: payloadRead.map { TrainingJudge.sameMaths($0, written.latex) },
                                            agree: agree, sure: sure, strokes: mine.count, perStrokeMs: perStroke, penUpMs: perStroke.last ?? -1))
            }
            if (ci + 1) % 25 == 0 { print("MYSCRIPT \(label): \(ci + 1)/\(cases.count) cases") }
        }
        // every payload the cached run met (the replay's lines as the clusterer grouped them)
        for r in cacheReads { await replayRead(r.x, r.y) }

        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        try enc.encode(replay).write(to: out.appendingPathComponent("\(label)-reads.json"))
        try enc.encode(outcomes).write(to: out.appendingPathComponent("\(label)-lines.json"))
        let summary = Self.summary(outcomes, label: label, replay: replay.count)
        print(summary)
        try summary.write(to: out.appendingPathComponent("\(label)-summary.txt"), atomically: true, encoding: .utf8)
    }

    /// Totals only (no line's content).
    static func summary(_ lines: [LineOutcome], label: String, replay: Int) -> String {
        func pct(_ a: Int, _ b: Int) -> String { b == 0 ? "-" : String(format: "%.1f%%", 100 * Double(a) / Double(b)) }
        func q(_ xs: [Double], _ p: Double) -> String {
            let s = xs.filter { $0 >= 0 }.sorted()
            guard !s.isEmpty else { return "-" }
            return String(format: "%.0f", s[min(s.count - 1, Int(Double(s.count) * p))])
        }
        let both = lines.filter { $0.mathpix != nil }
        let agreed = both.filter { $0.agree == true }
        let disagreed = both.filter { $0.agree == false }
        let sure = lines.filter(\.sure)
        var s = "MYSCRIPT \(label)\n"
        s += "lines \(lines.count): MyScript read right \(pct(lines.filter(\.myscriptRight).count, lines.count))"
        s += " (one go on the payload \(pct(lines.filter { $0.payloadRight == true }.count, lines.filter { $0.payloadRight != nil }.count)))\n"
        s += "with a cached Mathpix read: \(both.count); Mathpix right \(pct(both.filter { $0.mathpixRight == true }.count, both.count)); "
        s += "MyScript right \(pct(both.filter(\.myscriptRight).count, both.count))\n"
        s += "agree \(pct(agreed.count, both.count)) — right when they agree \(pct(agreed.filter(\.myscriptRight).count, agreed.count)); "
        s += "disagree \(pct(disagreed.count, both.count)) (Mathpix right \(disagreed.filter { $0.mathpixRight == true }.count), MyScript right \(disagreed.filter(\.myscriptRight).count), neither \(disagreed.filter { !$0.myscriptRight && $0.mathpixRight != true }.count))\n"
        s += "sure: \(pct(sure.count, lines.count)) of lines; right when sure \(pct(sure.filter(\.myscriptRight).count, sure.count)); "
        s += "Mathpix right on those \(pct(sure.filter { $0.mathpixRight == true }.count, sure.filter { $0.mathpix != nil }.count))\n"
        let unsure = lines.filter { !$0.sure }
        s += "unsure: \(unsure.count) lines; MyScript right \(pct(unsure.filter(\.myscriptRight).count, unsure.count)); Mathpix right \(pct(unsure.filter { $0.mathpixRight == true }.count, unsure.filter { $0.mathpix != nil }.count))\n"
        // first, as the app would do it: sure → MyScript, else Mathpix
        let firstRight = lines.filter { $0.sure ? $0.myscriptRight : ($0.mathpixRight ?? false) }.count
        s += "first (sure → MyScript, else Mathpix): right \(pct(firstRight, lines.count)) vs Mathpix alone \(pct(lines.filter { $0.mathpixRight == true }.count, lines.count)); Mathpix calls saved \(pct(sure.count, lines.count))\n"
        let per = lines.flatMap(\.perStrokeMs)
        s += "latency per stroke (add → read) median \(q(per, 0.5)) ms, p90 \(q(per, 0.9)) ms, max \(q(per, 1)) ms\n"
        s += "pen-up → LaTeX (the line's last stroke) median \(q(lines.map(\.penUpMs), 0.5)) ms, p90 \(q(lines.map(\.penUpMs), 0.9)) ms\n"
        s += "reads for the replay: \(replay)\n"
        return s
    }
}
