import AgathonBoard
import AgathonBrain
import Foundation

/// The on-device reader on the board (docs/ONDEVICE-READER.md; the policy is `OnDeviceServices`'s).
///
/// While the kid writes, each fresh stroke goes to the recognizer of the line it belongs to (the line
/// being written, or one the pen went back to: `PenRhythm.joins`), off the main thread, so the line's
/// read is ready about when the pen lifts. When a read is asked for (the gate's, an early read's) the
/// routes' wrapper takes the read of the recognizer that watched exactly those strokes; ink grouped
/// another way is read in one go.
///
/// In `first`, a line whose on-device read is in and sure, and that looks finished (`LineShape`, as the
/// pause's early read), is read at once (`EarlyTrigger.onDeviceSettled`) instead of waiting for the
/// kid's pause or the quiet gate: its read costs nothing, so the tick comes almost as the pen lifts.
/// Recognizers are released when their ink moves or is rubbed out, past `OnDeviceTiming.maxLines`, and
/// when the screen changes.
extension LiveLoop {
    /// The routes' on-device wrapper (every loop has one).
    var onDevice: OnDeviceServices? { services as? OnDeviceServices }

    /// The on-device reader's mode on this board (off without a reader).
    public var onDeviceMode: OnDeviceMode { onDevice?.mode ?? .off }

    /// What the on-device reader did on this board.
    public var onDeviceStats: OnDeviceStats { onDevice?.stats ?? OnDeviceStats() }

    /// An admin's own choice on their iPad, over the server's (nil: the server's). The app calls it only
    /// for an admin's boards (Account → On-device reader (test)).
    public func setOnDeviceOverride(_ mode: OnDeviceMode?) {
        onDevice?.override = mode
        if onDeviceMode == .off { dropOnDevice() } else { onDevice?.reader?.prepare() }
    }

    /// The loop is made: its wrapper reads for it.
    func onDeviceAttach() {
        onDevice?.loop = self
    }

    // MARK: - the kid's pen

    /// The kid's ink changed (`storeChanged`): recognizers of ink that moved or went are released; a
    /// fresh stroke goes to its line's recognizer.
    func onDeviceInk(fresh: [StrokeRecord], changed: Set<String>) {
        guard let od = onDevice, od.mode != .off, let reader = od.reader else {
            if !onDeviceBook.lines.isEmpty { dropOnDevice() }
            return
        }
        let book = onDeviceBook
        if !changed.isEmpty {
            for line in book.lines where line.strokeIds.contains(where: changed.contains) { book.release(line) }
        }
        // (a replay can land several strokes in one change: in the order written)
        for s in Self.inWritingOrder(fresh) { onDeviceAdd(s, reader: reader) }
    }

    /// One fresh stroke to its line's recognizer; its read, when in, may settle the line.
    func onDeviceAdd(_ s: StrokeRecord, reader: any OnDeviceMathReader) {
        let book = onDeviceBook
        let box = StrokeBounds.of(s)
        // the line it joins: the one written last first, then any other the pen went back to
        let line: OnDeviceBook.Line
        if let open = book.lines.sorted(by: { $0.touchedAt > $1.touchedAt }).first(where: { $0.box.map { PenRhythm.joins(box, $0) } ?? false }) {
            line = open
        } else {
            guard let fresh = reader.beginLine(mmPerUnit: OnDeviceTiming.mmPerPoint * (board.fitZoom ?? 1)) else { return }
            line = OnDeviceBook.Line(fresh)
            book.add(line)
        }
        let id = s.id.rawValue
        line.strokeIds.append(id)
        line.boxes.append(box)
        line.box = line.box.map { $0.union(box) } ?? box
        line.touchedAt = scheduler.now
        let handed = ContinuousClock.now
        line.lastAdded = handed
        line.recognizer.add(Self.onDeviceStroke(s))
        let count = line.strokeIds.count
        let gen = generation
        track { [weak self, weak line] in
            guard let line, let read = await line.recognizer.read(), let self, gen == self.generation else { return }
            let ms = Self.ms(since: handed)
            self.onDevice?.note { $0.perStrokeMs.append(ms) }
            // a later stroke's read may already be in
            guard line.strokeIds.count == count, line.latest.map({ $0.strokeIds.count <= count }) ?? true else { return }
            line.latest = OnDeviceRead(latex: read.latex, confidence: read.confidence, strokeIds: line.strokeIds, ms: ms)
            self.onDeviceMaybeSettled(line, stroke: id)
        }
    }

    /// `first`: the line just written looks finished and its on-device read is in and sure: read it now.
    func onDeviceMaybeSettled(_ line: OnDeviceBook.Line, stroke id: String) {
        guard onDeviceMode == .first, let target = earlyStroke, target.id == id, target.seq == inkSeq, !penDown, !board.isPenDown,
              let read = line.latest, read.strokeIds.count == line.strokeIds.count, let last = line.boxes.last,
              LineShape.looksFinished(line.boxes, last: last, answerAfterEquals: answerAfterEqualsWanted) else { return }
        let seq = inkSeq
        let brain = self.brain
        track { [weak self] in
            guard await OnDeviceAgreement.sure(read, brain: brain), let self, seq == self.inkSeq else { return }
            self.onDevice?.note { $0.settled += 1 }
            self.readEarly(.onDeviceSettled)
        }
    }

    /// Everything on-device on this screen goes (a reset, a screen left, the reader turned off).
    func dropOnDevice() {
        onDeviceBook.releaseAll()
    }

    // MARK: - a read asked for

    /// The on-device read of the strokes `request` is about: the recognizer that watched exactly them,
    /// else a one-off read of that ink. Nil when the request's strokes are not known (the wrapper then
    /// reads the request's own).
    func onDeviceRead(for request: RecognizeRequest, reader: any OnDeviceMathReader) async -> OnDeviceRead? {
        let n = request.strokes.x.count
        // the line's strokes (an early read's line is the clusterer's, not the loop's yet: its strokes are
        // the early read's with as many)
        var ids: [String]?
        if let line = lines[request.lineId], line.ink.strokeIds.count == n {
            ids = line.ink.strokeIds
        } else if let early = earlyReads.values.filter({ $0.strokeIds.count == n }).max(by: { $0.startedAt < $1.startedAt }) {
            ids = Array(early.strokeIds)
        }
        guard let ids else { return nil }
        let wanted = Set(ids)
        if let line = onDeviceBook.lines.first(where: { Set($0.strokeIds) == wanted }) {
            let since = line.lastAdded
            let count = line.strokeIds.count
            guard let read = await line.recognizer.read() else { return nil }
            let ms = Self.ms(since: since)
            onDevice?.note { $0.penUpMs.append(ms) }
            return OnDeviceRead(latex: read.latex, confidence: read.confidence, strokeIds: Array(line.strokeIds.prefix(count)), ms: ms)
        }
        // ink grouped another way: read in one go, in the order it was written
        let records = Self.inWritingOrder(ids.compactMap { board.store.stroke(RecordID($0)) })
        guard records.count == ids.count else { return nil }
        let started = ContinuousClock.now
        guard var read = await reader.read(records.map(Self.onDeviceStroke), mmPerUnit: OnDeviceTiming.mmPerPoint * (board.fitZoom ?? 1)) else { return nil }
        read.ms = Self.ms(since: started)
        read.strokeIds = records.map(\.id.rawValue)
        onDevice?.note { $0.oneOff += 1 }
        return read
    }

    // MARK: - helpers

    var onDeviceBook: OnDeviceBook {
        onDevice?.book ?? OnDeviceBook.none
    }

    /// A board stroke as the reader takes it: page units, each point's time.
    static func onDeviceStroke(_ s: StrokeRecord) -> OnDeviceStroke {
        var x: [Double] = [], y: [Double] = [], t: [Double] = []
        x.reserveCapacity(s.points.count)
        y.reserveCapacity(s.points.count)
        for p in s.points {
            let v = s.pagePoint(p)
            x.append(v.x)
            y.append(v.y)
            // (a stroke never timed, or a test's at time 0, goes untimed)
            if let start = s.start, start > 0 { t.append(start + Double(p.t)) }
        }
        return OnDeviceStroke(id: s.id.rawValue, x: x, y: y, t: t)
    }

    /// Strokes by their pen-down time, those untimed in the order given.
    static func inWritingOrder(_ strokes: [StrokeRecord]) -> [StrokeRecord] {
        strokes.enumerated().sorted { a, b in
            let ta = a.element.start ?? 0, tb = b.element.start ?? 0
            return ta != tb ? ta < tb : a.offset < b.offset
        }.map(\.element)
    }

    static func ms(since t: ContinuousClock.Instant) -> Double {
        let d = ContinuousClock.now - t
        return Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
    }
}

/// The line recognizers a loop keeps (main actor only).
@MainActor
final class OnDeviceBook {
    final class Line {
        let recognizer: any OnDeviceLine
        var strokeIds: [String] = []
        var boxes: [BrainRect] = []
        var box: BrainRect?
        /// the read after all its strokes, once in
        var latest: OnDeviceRead?
        var touchedAt = 0.0
        var lastAdded = ContinuousClock.now

        init(_ recognizer: any OnDeviceLine) {
            self.recognizer = recognizer
        }
    }

    /// A book that keeps nothing (a loop without the wrapper).
    nonisolated static let none = OnDeviceBook()

    private(set) var lines: [Line] = []

    nonisolated init() {}

    func add(_ line: Line) {
        lines.append(line)
        while lines.count > OnDeviceTiming.maxLines {
            let oldest = lines.min(by: { $0.touchedAt < $1.touchedAt })!
            release(oldest)
        }
    }

    func release(_ line: Line) {
        line.recognizer.end()
        lines.removeAll { $0 === line }
    }

    func releaseAll() {
        for line in lines { line.recognizer.end() }
        lines.removeAll()
    }
}
