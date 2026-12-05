import AgathonBrain
import AgathonKit
import Foundation
import os

/// The Live routes with the on-device reader in front of the recognizer (docs/ONDEVICE-READER.md).
///
/// Every loop's routes are wrapped in one of these (`LiveLoop.init`); with the mode `off`, the default,
/// it passes every call through untouched and the reader is never started. Every read of the loop
/// comes through `recognize` (the quiet gate's, an early read's, a stacked sum's rows), so the policy
/// lives here, in one place:
///
/// - **off**: Mathpix (the route), as before.
/// - **shadow**: Mathpix reads the line and decides; the on-device read of the same strokes is taken
///   beside it and whether the two agree is counted and logged. Nothing the kid sees changes.
/// - **first**: the on-device read, when it is sure (`OnDeviceAgreement.sure`), is the line's reading at
///   once: no call, no ink, no wait. An unsure one goes to Mathpix, and when both read the line their
///   agreement rides on the answer (`second` / `agree`, as the server's second opinion does): a
///   disagreement makes the tutor ask "Is this right?" and never ring. Mathpix failing on a line the
///   reader read unsure leaves that read, held in doubt (asked about, never ringed).
///
/// A mark never flips: a sure read is never confirmed after the fact (`confirmSure` only logs).
///
/// The mode is the server's (`capabilities().onDevice`, read on every capabilities call) unless an admin
/// overrides it on their iPad (`override`); it is `off` whenever there is no reader.
public final class OnDeviceServices: LiveServices, @unchecked Sendable {
    static let log = Logger(subsystem: "app.agathon.ios", category: "ondevice")

    /// The routes underneath.
    public let upstream: LiveServices
    let brain: Brain
    private let lock = NSLock()
    private var _reader: (any OnDeviceMathReader)?
    private var _serverMode: OnDeviceMode = .off
    private var _override: OnDeviceMode?
    private var _stats = OnDeviceStats()
    /// on-device reads not yet told to the server (they ride on the next check)
    private var _pending: [(report: OnDeviceReadReport, strokeIds: [String])] = []
    /// In `first`, a sure read is also sent to Mathpix in the background, only to count agreement (it
    /// costs a read and ink, and never changes the mark). Off by default.
    public var confirmSure = false
    /// The loop the reads are for (the strokes a request is about).
    @MainActor weak var loop: LiveLoop?
    /// The loop's line recognizers (`LiveLoop+OnDevice`).
    let book = OnDeviceBook()

    init(upstream: LiveServices, brain: Brain, reader: (any OnDeviceMathReader)?) {
        self.upstream = upstream
        self.brain = brain
        _reader = reader
    }

    /// `services` with the on-device reader in front (a loop's own: a wrapped one is wrapped afresh
    /// around the same routes, keeping its reader and modes).
    static func wrap(_ services: LiveServices, brain: Brain) -> OnDeviceServices {
        if let w = services as? OnDeviceServices {
            let fresh = OnDeviceServices(upstream: w.upstream, brain: brain, reader: w.reader)
            fresh.serverMode = w.serverMode
            fresh.override = w.override
            fresh.confirmSure = w.confirmSure
            return fresh
        }
        return OnDeviceServices(upstream: services, brain: brain, reader: OnDeviceReaders.shared)
    }

    /// The routes as the app made them (what the loop's learning record connects through).
    static func unwrap(_ services: LiveServices) -> LiveServices {
        (services as? OnDeviceServices)?.upstream ?? services
    }

    // MARK: - the switch

    /// The reader (the app's, or a test's). Nil: always off.
    public var reader: (any OnDeviceMathReader)? {
        get { lock.withLock { _reader } }
        set { lock.withLock { _reader = newValue } }
    }

    /// What the server said (`LIVE_ONDEVICE_READER`).
    public internal(set) var serverMode: OnDeviceMode {
        get { lock.withLock { _serverMode } }
        set { lock.withLock { _serverMode = newValue } }
    }

    /// An admin's choice on their iPad (nil: the server's).
    public internal(set) var override: OnDeviceMode? {
        get { lock.withLock { _override } }
        set { lock.withLock { _override = newValue } }
    }

    /// The mode in force.
    public var mode: OnDeviceMode {
        lock.withLock { _reader == nil ? .off : (_override ?? _serverMode) }
    }

    /// What the reader has done on this board (the Lab, the logs, the bench).
    public var stats: OnDeviceStats { lock.withLock { _stats } }

    func note(_ change: (inout OnDeviceStats) -> Void) {
        lock.withLock { change(&_stats) }
    }

    // MARK: - LiveServices

    /// The routes' direct-read session (docs/IPAD-SPEED.md) is theirs: the wrapper only passes it on, or
    /// the loop (which always wraps) would never mint a session nor read on a guess.
    public func prepareReads() { upstream.prepareReads() }
    public var readsAreFlat: Bool { upstream.readsAreFlat }

    public func capabilities() async throws -> LiveCapabilities {
        let caps = try await upstream.capabilities()
        serverMode = OnDeviceMode(lenient: caps.onDevice?.reader == "myscript" ? caps.onDevice?.mode : nil)
        // about to be wanted: the licence and the assets are fetched now, before the first stroke
        if mode != .off { reader?.prepare() }
        return caps
    }

    public func recognize(_ request: RecognizeRequest) async throws -> RecognizeResponse {
        let mode = self.mode
        // the crop retry goes to the server's crop reader, as before
        guard mode != .off, request.cropOnly != true else { return try await upstream.recognize(request) }
        switch mode {
        case .off:
            return try await upstream.recognize(request)
        case .shadow:
            // Mathpix's read is not held up by the reader's
            let upstream = self.upstream
            async let server = upstream.recognize(request)
            let local = await localRead(request)
            let res = try await server
            let agree = await compare(local, with: res.latex, shadow: true)
            if let local, !local.latex.isEmpty {
                report(request.lineId, local, sure: await OnDeviceAgreement.sure(local, brain: brain), agreed: agree)
            }
            return res
        case .first:
            let local = await localRead(request)
            if let local, await OnDeviceAgreement.sure(local, brain: brain) {
                note { $0.used += 1 }
                report(request.lineId, local, sure: true, agreed: nil)
                if confirmSure {
                    let upstream = self.upstream
                    Task { [weak self] in
                        guard let res = try? await upstream.recognize(request) else { return }
                        await self?.compare(local, with: res.latex, shadow: true)
                    }
                }
                return RecognizeResponse(latex: local.latex, text: "", kind: "math", confidence: Self.sureConfidence, provider: "myscript", ms: local.ms)
            }
            do {
                var res = try await upstream.recognize(request)
                note { $0.toServer += 1 }
                if let local, !local.latex.isEmpty, res.second == nil {
                    let agree = await compare(local, with: res.latex, shadow: false)
                    res.second = RecognizeResponse.SecondRead(latex: local.latex, confidence: local.confidence)
                    res.agree = agree
                    report(request.lineId, local, sure: false, agreed: agree)
                }
                return res
            } catch {
                // Mathpix had nothing for it (it could not read it, or failed): the reader's unsure read,
                // held in doubt — asked about ("Is this right?"), never ringed
                guard let local, !local.latex.isEmpty, !Task.isCancelled, !(error is CancellationError),
                      LiveFailure.from(error) != .other("cancelled"), LiveFailure.from(error) != .offline else { throw error }
                note { $0.unsureKept += 1 }
                report(request.lineId, local, sure: false, agreed: nil)
                return RecognizeResponse(latex: local.latex, text: "", kind: "math", confidence: Self.unsureConfidence, provider: "myscript", ms: local.ms)
            }
        }
    }

    /// A sure on-device read's confidence on the line (over `PageTiming.askBelowConfidence`: not asked about).
    static let sureConfidence = 0.995
    /// An unsure on-device read kept because Mathpix had nothing: asked about (under 0.9), still a read (over 0.6).
    static let unsureConfidence = 0.85

    /// The two reads' agreement, counted (and logged in shadow). True when they agree.
    @discardableResult
    func compare(_ local: OnDeviceRead?, with server: String, shadow: Bool) async -> Bool {
        guard let local, !local.latex.isEmpty else {
            note { $0.localEmpty += 1 }
            return false
        }
        let agree = await OnDeviceAgreement.agree(local.latex, server, brain: brain)
        note { s in
            if agree { s.agreed += 1 } else { s.disagreed += 1 }
        }
        if shadow {
            Self.log.notice("ondevice: shadow \(agree ? "agree" : "disagree", privacy: .public) (\(Int(local.ms), privacy: .public) ms)")
        }
        return agree
    }

    /// The on-device read of the request's strokes: the loop's recognizer that watched them being
    /// written, else a one-off read of the line's ink, else of the request's own strokes.
    func localRead(_ request: RecognizeRequest) async -> OnDeviceRead? {
        guard let reader else { return nil }
        if let loop = await loop, let read = await loop.onDeviceRead(for: request, reader: reader) {
            note { $0.reads += 1 }
            return read
        }
        // the payload's own strokes (normalised to about 180 units tall: a line about 12 mm tall)
        let strokes = zip(request.strokes.x, request.strokes.y).enumerated().map { OnDeviceStroke(id: "p\($0.offset)", x: $0.element.0, y: $0.element.1) }
        let read = await reader.read(strokes, mmPerUnit: OnDeviceTiming.payloadMmPerUnit)
        note { $0.reads += 1; $0.oneOff += 1 }
        return read
    }

    public func reread(_ request: RereadRequest) async throws -> RereadResponse { try await upstream.reread(request) }
    public func setup(_ request: SetupRequest) async throws -> SetupResponse { try await upstream.setup(request) }
    /// The check carries the on-device reads since the last one: the server's only sight of the lines
    /// that never came to the recognizer (logged there, never prompted).
    public func check(_ request: CheckRequest) -> LiveEventStream {
        let pending = lock.withLock {
            defer { _pending.removeAll() }
            return _pending
        }
        guard !pending.isEmpty else { return upstream.check(request) }
        // a read made early was asked for under the early read's id: named by the board line its strokes
        // became, as the check names its lines (the loop asks from the main actor)
        let lines: [(id: String, strokes: Set<String>)] = Thread.isMainThread
            ? MainActor.assumeIsolated { (loop?.lines.values).map { $0.map { ($0.id, Set($0.ink.strokeIds)) } } ?? [] }
            : []
        var reads: [OnDeviceReadReport] = []
        for p in pending {
            var r = p.report
            let ids = Set(p.strokeIds)
            if let best = lines.max(by: { $0.strokes.intersection(ids).count < $1.strokes.intersection(ids).count }),
               !best.strokes.isDisjoint(with: ids) { r.lineId = best.id }
            // one line read twice (early, then whole): its last read
            reads.removeAll { $0.lineId == r.lineId }
            reads.append(r)
        }
        var request = request
        request.reads = reads
        return upstream.check(request)
    }

    /// The reads waiting for the next check.
    var pendingReports: [OnDeviceReadReport] { lock.withLock { _pending.map(\.report) } }

    func report(_ lineId: String, _ read: OnDeviceRead, sure: Bool, agreed: Bool?) {
        let r = OnDeviceReadReport(lineId: String(lineId.prefix(64)), reader: "myscript", ms: min(max(read.ms, 0), 60_000), sure: sure, agreed: agreed)
        lock.withLock {
            _pending.removeAll { $0.report.lineId == r.lineId }
            _pending.append((r, read.strokeIds))
            if _pending.count > OnDeviceTiming.maxReports { _pending.removeFirst(_pending.count - OnDeviceTiming.maxReports) }
        }
    }
    public func solve(_ request: SolveRequest) -> LiveEventStream { upstream.solve(request) }
}

/// What the on-device reader did on a board.
public struct OnDeviceStats: Equatable, Sendable {
    /// on-device reads taken (each request in shadow or first)
    public var reads = 0
    /// …of which were one-off reads (no recognizer had watched those strokes)
    public var oneOff = 0
    /// first: sure reads used as the line's reading (no call)
    public var used = 0
    /// first: unsure reads sent to Mathpix
    public var toServer = 0
    /// first: unsure reads kept because Mathpix had nothing
    public var unsureKept = 0
    /// both read the line: they agreed / disagreed; the reader read nothing
    public var agreed = 0
    public var disagreed = 0
    public var localEmpty = 0
    /// per stroke: the stroke handed over → its line's read ready (ms)
    public var perStrokeMs: [Double] = []
    /// the line's last stroke handed over → its read ready (ms), per line read
    public var penUpMs: [Double] = []
    /// lines read early because the on-device read settled
    public var settled = 0
}

/// The on-device reader's sizes and waits.
public enum OnDeviceTiming {
    /// one page unit on the glass, at zoom 1 (an iPad point: 1/132 in)
    public static let mmPerPoint = 25.4 / 132
    /// a recognizer payload's unit (lines normalised to about 180 units tall: about 12 mm)
    public static let payloadMmPerUnit = 12.0 / 180
    /// line recognizers kept at once (the oldest is released past it)
    public static let maxLines = 4
    /// on-device reads kept for the next check (the server takes 60)
    public static let maxReports = 60
}
