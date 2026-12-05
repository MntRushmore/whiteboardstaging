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

    // MARK: - what the server still sees

    @Test func theReadsRideOnTheNextCheckAndTheLinesSayWhoReadThem() async throws {
        let h = Harness(mode: .feedback)
        let problem = KidHands.strokes("2x + 3 = 11", at: Vec2(200, 120), scale: 1.4)
        let step = KidHands.strokes("2x = 8", at: Vec2(200, 220), scale: 1.4)
        let slip = KidHands.strokes("x = 5", at: Vec2(200, 320), scale: 1.4)
        let r = reader([problem.count: "2x + 3 = 11", step.count: "2x = 8", slip.count: "x = 5"])
        use(h, r, .first)
        await h.start()
        for ink in [problem, step, slip] {
            h.board.kidWrites(ink)
            await h.pass(700)
        }
        #expect(h.services.recognizeRequests.isEmpty)
        let lines = h.loop.lines.values
        #expect(lines.count == 3 && lines.allSatisfy { $0.provider == .myscript }, "the line's record says MyScript read it")
        let slipId = try #require(lines.first { $0.latex == "x = 5" }?.id)
        h.loop.helpMe()
        await h.pass(100)
        let req = try #require(h.services.checkRequests.first)
        let reads = try #require(req.reads)
        #expect(Set(reads.map(\.lineId)) == Set(lines.map(\.id)))
        #expect(reads.allSatisfy { $0.reader == "myscript" && $0.sure && $0.agreed == nil })
        #expect(reads.contains { $0.lineId == slipId })
        #expect(h.loop.onDevice?.pendingReports.isEmpty == true, "told once")
        let body = String(decoding: try JSONEncoder().encode(req), as: UTF8.self)
        #expect(body.contains("\"reads\""), "on the wire as the server reads it")
        var plain = req
        plain.reads = nil
        #expect(!String(decoding: try JSONEncoder().encode(plain), as: UTF8.self).contains("reads"), "and absent when there are none")
    }

    @Test func shadowReportsWhetherTheyAgreedAndWhetherItWouldHaveBeenUsed() async throws {
        let h = Harness()
        let w = Work()
        let r = reader([w.problem.count: "2x+3=11", w.step.count: "2x = 6"])
        use(h, r, .shadow)
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(700)
        let reports = try #require(h.loop.onDevice?.pendingReports)
        #expect(reports.count == 2)
        let agreed: [Bool?] = reports.map { $0.agreed }
        let allSure = reports.allSatisfy { $0.sure }
        #expect(agreed == [true, false])
        #expect(allSure)
        #expect(h.loop.lines.values.allSatisfy { $0.provider == .mathpix }, "Mathpix read them")
    }

    // MARK: - made when first wanted

    @Test func thePreparedReaderReadsNothingUntilItIsMadeThenReads() async throws {
        let made = Counter()
        let fake = reader([3: "x = 4"])
        let prepared = PreparedOnDeviceReader(name: "myscript") {
            made.tick()
            try await Task.sleep(for: .milliseconds(30))
            return fake
        }
        #expect(prepared.state == .idle && made.value == 0, "nothing until wanted")
        #expect(prepared.beginLine(mmPerUnit: 0.2) == nil, "wanted: not ready yet, Mathpix reads")
        #expect(prepared.beginLine(mmPerUnit: 0.2) == nil)
        #expect(prepared.state == .preparing)
        #expect(await prepared.ready())
        #expect(made.value == 1, "made once")
        let line = try #require(prepared.beginLine(mmPerUnit: 0.2))
        for k in 0..<3 { line.add(OnDeviceStroke(id: "s\(k)", x: [0, 1], y: [0, 1])) }
        #expect(await line.read()?.latex == "x = 4")
    }

    @Test func aFailedPreparationIsRetriedLaterNeverInALoop() async throws {
        let made = Counter()
        let clock = Clock()
        let prepared = PreparedOnDeviceReader(name: "myscript", retryAfter: 300, now: { clock.now }) {
            made.tick()
            throw OnDeviceLicensing.Refusal.notOffered
        }
        prepared.prepare()
        #expect(await prepared.ready() == false)
        guard case .failed = prepared.state else { Issue.record("\(prepared.state)"); return }
        prepared.prepare()
        _ = prepared.beginLine(mmPerUnit: 0.2)
        #expect(await prepared.ready() == false)
        #expect(made.value == 1, "not again within five minutes")
        clock.now = clock.now.addingTimeInterval(301)
        prepared.prepare()
        _ = await prepared.ready()
        #expect(made.value == 2)
    }

    @Test func theServerSayingTheModeIsOnGetsTheReaderReadyBeforeTheFirstStroke() async throws {
        let h = Harness()
        let made = Counter()
        let prepared = PreparedOnDeviceReader(name: "myscript") {
            made.tick()
            return FakeOnDeviceReader()
        }
        h.loop.onDevice?.reader = prepared
        h.services.capabilitiesOnDevice = LiveCapabilities.OnDeviceCapability(reader: "myscript", mode: "shadow")
        await h.start()
        _ = await prepared.ready()
        #expect(made.value == 1 && prepared.state == .ready)
    }

    // MARK: - the licence

    @Test func theLicenceIsTheServersKeptAndRefreshedWhenItChanges() async throws {
        let store = MemoryStore()
        let a = Data([1, 2, 3]), b = Data([4, 5, 6])
        let first = try await OnDeviceLicensing.current(store: store) { have in
            #expect(have == nil)
            return OnDeviceLicenseResponse(mode: "first", version: "aaaaaaaaaaaaaaaa", certificate: a.base64EncodedString())
        }
        #expect(first.certificate == a && store.load() == first, "kept")
        let same = try await OnDeviceLicensing.current(store: store) { have in
            #expect(have == "aaaaaaaaaaaaaaaa", "asks with the version kept")
            return OnDeviceLicenseResponse(mode: "first", version: "aaaaaaaaaaaaaaaa", unchanged: true)
        }
        #expect(same == first && store.saves == 1)
        let changed = try await OnDeviceLicensing.current(store: store) { _ in
            OnDeviceLicenseResponse(mode: "first", version: "bbbbbbbbbbbbbbbb", certificate: b.base64EncodedString())
        }
        #expect(changed.certificate == b && store.load()?.version == "bbbbbbbbbbbbbbbb", "the new licence replaces it")
        let offline = try await OnDeviceLicensing.current(store: store) { _ in throw APIError.network(.notConnectedToInternet) }
        #expect(offline == changed, "offline: the one kept")
        await #expect(throws: OnDeviceLicensing.Refusal.notOffered) {
            try await OnDeviceLicensing.current(store: store) { _ in
                throw APIError.http(HTTPFailure(status: 404, code: "not_found", message: "Not found.", retryAfterMs: nil, requestId: nil))
            }
        }
        await #expect(throws: (any Error).self, "nothing kept, offline: nothing to run with") {
            try await OnDeviceLicensing.current(store: MemoryStore()) { _ in throw APIError.network(.notConnectedToInternet) }
        }
    }

    final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        var value: Int { lock.withLock { n } }
        func tick() { lock.withLock { n += 1 } }
    }

    final class Clock: @unchecked Sendable {
        private let lock = NSLock()
        private var t = Date(timeIntervalSince1970: 1_000_000)
        var now: Date {
            get { lock.withLock { t } }
            set { lock.withLock { t = newValue } }
        }
    }

    final class MemoryStore: OnDeviceLicenceStore, @unchecked Sendable {
        private let lock = NSLock()
        private var kept: OnDeviceLicence?
        private var n = 0
        var saves: Int { lock.withLock { n } }
        func load() -> OnDeviceLicence? { lock.withLock { kept } }
        func save(_ licence: OnDeviceLicence) { lock.withLock { kept = licence; n += 1 } }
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
