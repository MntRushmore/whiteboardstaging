import AgathonBoard
import AgathonBrain
import AgathonKit
import Foundation
import Testing
@testable import AgathonLive

/// The on-device reader (docs/ONDEVICE-READER.md) with a fake reader: off changes nothing; shadow only
/// counts; first ticks a sure read with no call, sends an unsure one to Mathpix, asks instead of ringing
/// when the two disagree; recognizers follow the kid's lines and are released.
@MainActor
@Suite(.serialized)
struct OnDeviceTests {
    /// Two lines, each its own stroke count, so the fake reader can tell them apart.
    struct Work {
        let problem: [[Vec2]]
        let step: [[Vec2]]
        init(_ a: String = "2x + 3 = 11", _ b: String = "2x = 8") {
            problem = KidHands.strokes(a, at: Vec2(200, 120), scale: 1.4)
            step = KidHands.strokes(b, at: Vec2(200, 220), scale: 1.4)
        }
    }

    func reader(_ reads: [Int: String]) -> FakeOnDeviceReader {
        let r = FakeOnDeviceReader()
        r.reads = { reads[$0] }
        return r
    }

    func use(_ h: Harness, _ reader: FakeOnDeviceReader, _ mode: OnDeviceMode) {
        h.loop.onDevice?.reader = reader
        h.loop.setOnDeviceOverride(mode)
    }

    // MARK: - off

    @Test func withNoReaderNothingChanges() async throws {
        let h = Harness()
        await h.start()
        #expect(h.loop.onDeviceMode == .off)
        #expect(h.loop.onDevice != nil, "every loop's routes are wrapped, passing through")
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(700)
        #expect(h.services.recognizeRequests.count == 2)
        #expect(h.board.mark(on: "2x = 8") == .tick)
    }

    @Test func aReaderWithTheServerSayingOffIsNeverStarted() async throws {
        let h = Harness()
        let w = Work()
        let r = reader([w.step.count: "2x = 8"])
        h.loop.onDevice?.reader = r
        await h.start()
        #expect(h.loop.onDeviceMode == .off, "the fake server says nothing of it: off")
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        #expect(r.begun == 0 && r.added == 0 && r.oneOff == 0)
        #expect(h.services.recognizeRequests.count == 1)
    }

    @Test func theServersSwitchAndTheAdminsOverride() async throws {
        let h = Harness()
        let r = FakeOnDeviceReader()
        let od = try #require(h.loop.onDevice)
        od.reader = r
        let decode = { (json: String) in try JSONDecoder().decode(LiveCapabilities.self, from: Data(json.utf8)) }
        let old = try decode(#"{"recognizer":"mathpix","liveEnabled":true}"#)
        #expect(old.onDevice == nil, "an older server: no field")
        let first = try decode(#"{"recognizer":"mathpix","liveEnabled":true,"onDevice":{"reader":"myscript","mode":"first"}}"#)
        #expect(first.onDevice?.mode == "first")
        #expect(OnDeviceMode(lenient: "FIRST ") == .first && OnDeviceMode(lenient: "sometimes") == .off && OnDeviceMode(lenient: nil) == .off)
        od.serverMode = .first
        #expect(h.loop.onDeviceMode == .first)
        h.loop.setOnDeviceOverride(.off)
        #expect(h.loop.onDeviceMode == .off, "the admin's own iPad: off over the server's first")
        h.loop.setOnDeviceOverride(nil)
        #expect(h.loop.onDeviceMode == .first)
        od.reader = nil
        #expect(h.loop.onDeviceMode == .off, "no reader: always off")
    }

    // MARK: - first

    @Test func firstASureReadIsTheLinesReadingWithNoCallAndNoWait() async throws {
        let h = Harness()
        let w = Work()
        let r = reader([w.problem.count: "2x + 3 = 11", w.step.count: "2x = 8"])
        use(h, r, .first)
        await h.start()
        h.board.kidWrites(w.problem)
        await h.pass(700)
        h.board.kidWrites(w.step)
        await h.pass(20)
        #expect(h.board.mark(on: "2x = 8") == .tick, "ticked as the pen lifts: the read was in, the line looked finished")
        #expect(h.services.recognizeRequests.isEmpty, "no Mathpix call, no ink")
        #expect(h.loop.onDeviceStats.used >= 2 && h.loop.onDeviceStats.settled >= 1)
        #expect(r.begun == 2, "one recognizer per line")
        #expect(r.oneOff == 0, "each read came from the recognizer that watched its strokes")
        let line = try #require(h.loop.lines.values.first { $0.latex == "2x = 8" })
        #expect(line.confidence >= PageTiming.askBelowConfidence, "a sure read is not asked about")
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.isEmpty)
    }

    @Test func firstAnUnsureReadGoesToMathpixAndTheyAgree() async throws {
        let h = Harness()
        let w = Work()
        // `2x = 8` read with a stray integral: not plain K–8 maths, so not sure
        let r = reader([w.problem.count: "2x + 3 = 11", w.step.count: "2x = 8 \\int"])
        use(h, r, .first)
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(700)
        #expect(h.services.recognizeRequests.count == 1, "only the unsure line went to Mathpix")
        #expect(h.board.mark(on: "2x = 8") == .tick, "Mathpix's read")
        #expect(h.loop.onDeviceStats.toServer == 1)
    }

    @Test func firstTwoReadersDisagreeingAskInsteadOfRinging() async throws {
        let h = Harness()
        // the kid's step (synthetic ink), which Mathpix reads as a slip; the reader is unsure (a stray symbol)
        let w = Work("2x + 3 = 11", "2x = 24")
        let r = reader([w.problem.count: "2x + 3 = 11", w.step.count: "2x = 8 \\Sigma"])
        use(h, r, .first)
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        let ids = h.board.kidWrites(w.step)
        await h.register(ids, reads: "2x = 9")
        await h.pass(3_000)
        #expect(h.services.recognizeRequests.count == 1)
        #expect(h.board.mark(on: "2x = 9") != .ring, "never ringed because two readers disagree")
        let line = try #require(h.loop.lines.values.first { $0.latex == "2x = 9" })
        #expect(h.loop.pages.second[line.id]?.agree == false)
        #expect(h.loop.readingState(line) == .asking, "the tutor asks: Is this right?")
        #expect(h.loop.onDeviceStats.disagreed == 1)
    }

    @Test func firstMathpixWithNothingKeepsTheUnsureReadInDoubt() async throws {
        let h = Harness()
        let w = Work()
        let r = reader([w.problem.count: "2x + 3 = 11 \\int", w.step.count: "2x = 8"])
        use(h, r, .first)
        await h.start()
        // nothing registered with Mathpix: it cannot read the problem line
        h.board.kidWrites(w.problem)
        await h.pass(3_000)
        let line = try #require(h.loop.lines.values.first)
        #expect(line.latex == "2x + 3 = 11 \\int")
        #expect(h.loop.readingState(line) == .asking, "held in doubt, never ringed")
        #expect(h.loop.onDeviceStats.unsureKept == 1)
    }

    // MARK: - shadow

    @Test func shadowMathpixDecidesAndTheAgreementIsCounted() async throws {
        let h = Harness()
        let w = Work()
        let r = reader([w.problem.count: "2x+3=11", w.step.count: "2x = 6"])
        use(h, r, .shadow)
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(700)
        #expect(h.services.recognizeRequests.count == 2, "Mathpix reads every line")
        #expect(h.board.mark(on: "2x = 8") == .tick, "Mathpix's read, whatever the reader said")
        let s = h.loop.onDeviceStats
        #expect(s.agreed == 1 && s.disagreed == 1, "`2x+3=11` is `2x + 3 = 11`; `2x = 6` is not `2x = 8`: \(s)")
        #expect(s.used == 0 && s.settled == 0, "shadow never reads early or uses its read")
        #expect(h.loop.pages.second.isEmpty, "and the kid sees nothing of it")
    }

    // MARK: - recognizers

    @Test func recognizersFollowTheLinesAndAreReleased() async throws {
        let h = Harness()
        let w = Work()
        let r = reader([:])
        use(h, r, .shadow)
        await h.start()
        let a = h.board.kidWrites(w.problem)
        await h.pass(50)
        #expect(r.begun == 1 && r.added == w.problem.count, "one line, one recognizer, every stroke")
        h.board.kidWrites(w.step)
        await h.pass(50)
        #expect(r.begun == 2)
        h.board.erase([a[0]])
        await h.pass(50)
        #expect(r.open == 1, "ink rubbed out: its line's recognizer goes")
        // more lines than are kept: the oldest go
        for (k, latex) in ["x = 1", "x = 3", "x = 4", "x = 5", "2x = 2"].enumerated() {
            h.board.kidWrites(KidHands.strokes(latex, at: Vec2(200, 320 + 100 * Double(k)), scale: 1.4))
        }
        await h.pass(50)
        #expect(r.open <= OnDeviceTiming.maxLines)
        h.loop.setOnDeviceOverride(.off)
        #expect(r.open == 0, "turned off: every recognizer released")
    }

    @Test func noLicenceMeansMathpixAsBefore() async throws {
        let h = Harness()
        let r = FakeOnDeviceReader()
        r.refuses = true
        use(h, r, .first)
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(700)
        #expect(h.board.mark(on: "2x = 8") == .tick)
        #expect(h.services.recognizeRequests.count == 2, "the reader read nothing, so Mathpix read both lines")
    }

    // MARK: - agreement

    @Test func agreementIsTheSameMathsNotTheSameString() async throws {
        let brain = TestBrain.shared
        try await brain.load()
        for (a, b) in [("3 x=15", "3x = 15"), ("x^{2}+1", "x^2 + 1"), ("2\\cdot 3=6", "2 \\times 3 = 6"), ("\\left(x+1\\right)", "(x+1)"),
                       ("x \\leq 4", "x\\le 4"), ("\\frac{1}{2}", "\\frac12"), ("y = 2x + 1", "y=2x+1.")] {
            #expect(await OnDeviceAgreement.agree(a, b, brain: brain), "\(a) ~ \(b)")
        }
        for (a, b) in [("x = 5", "x = 6"), ("0 = 5", "a = 5"), ("2x = 8", ""), ("12", "1 2 3")] {
            #expect(!(await OnDeviceAgreement.agree(a, b, brain: brain)), "\(a) ≁ \(b)")
        }
    }

    @Test func sureIsPlainMathsTheEngineReads() async throws {
        let brain = TestBrain.shared
        try await brain.load()
        for latex in ["2x + 3 = 11", "x = 4", "42", "\\frac{3}{4} + \\frac{1}{4} = 1", "3 \\times 4 = 12", "x \\geq -2", "\\sqrt{16} = 4"] {
            #expect(await OnDeviceAgreement.sure(OnDeviceRead(latex: latex), brain: brain), "\(latex)")
        }
        for latex in ["", "\\int x dx", "\\sum_{i} i", "x = 4 \\Sigma", "\\begin{array}{r} 1 \\\\ 2 \\end{array}"] {
            #expect(!(await OnDeviceAgreement.sure(OnDeviceRead(latex: latex), brain: brain)), "\(latex)")
        }
        #expect(!(await OnDeviceAgreement.sure(OnDeviceRead(latex: "x = 4", confidence: 0.5), brain: brain)), "the reader's own doubt")
        #expect(OnDeviceAgreement.flatRead("\\text { 12-5 }") == "12-5")
    }
}
