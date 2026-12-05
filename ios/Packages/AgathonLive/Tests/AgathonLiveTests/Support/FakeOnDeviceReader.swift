import Foundation
@testable import AgathonLive

/// An on-device reader for the tests (the real one, MyScript's, is never imported here): a line's read
/// is what `reads` says for its stroke count; a one-off read the same, for the strokes it is given.
final class FakeOnDeviceReader: OnDeviceMathReader, @unchecked Sendable {
    let name = "fake"
    private let lock = NSLock()
    private var _begun = 0
    private var _ended = 0
    private var _added = 0
    private var _oneOff = 0
    /// the read of `n` strokes (nil: it reads nothing)
    var reads: @Sendable (Int) -> String? = { _ in nil }
    /// `beginLine` refuses (no licence)
    var refuses = false

    var begun: Int { lock.withLock { _begun } }
    var ended: Int { lock.withLock { _ended } }
    var added: Int { lock.withLock { _added } }
    var oneOff: Int { lock.withLock { _oneOff } }
    /// recognizers alive now
    var open: Int { lock.withLock { _begun - _ended } }

    func beginLine(mmPerUnit: Double) -> (any OnDeviceLine)? {
        guard !refuses else { return nil }
        lock.withLock { _begun += 1 }
        return Line(reader: self)
    }

    func read(_ strokes: [OnDeviceStroke], mmPerUnit: Double) async -> OnDeviceRead? {
        lock.withLock { _oneOff += 1 }
        return reads(strokes.count).map { OnDeviceRead(latex: $0, strokeIds: strokes.map(\.id), ms: 1) }
    }

    final class Line: OnDeviceLine, @unchecked Sendable {
        let reader: FakeOnDeviceReader
        private let lock = NSLock()
        private var ids: [String] = []
        private var ended = false

        init(reader: FakeOnDeviceReader) {
            self.reader = reader
        }

        func add(_ stroke: OnDeviceStroke) {
            lock.withLock { ids.append(stroke.id) }
            reader.lock.withLock { reader._added += 1 }
        }

        func read() async -> OnDeviceRead? {
            let seen: [String] = lock.withLock { self.ids }
            let over: Bool = lock.withLock { self.ended }
            guard !over else { return nil }
            return reader.reads(seen.count).map { OnDeviceRead(latex: $0, strokeIds: seen, ms: 1) }
        }

        func end() {
            let first = lock.withLock { () -> Bool in
                defer { ended = true }
                return !ended
            }
            if first { reader.lock.withLock { reader._ended += 1 } }
        }
    }
}
