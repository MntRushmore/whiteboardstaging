import AgathonBrain
import Foundation
@testable import AgathonLive

/// The on-device reader for the real-ink replay (`RealInkBenchTests`, ONDEVICE=first|shadow): MyScript's
/// reads of the corpus, made beforehand on the simulator by `AgathonMyScriptTests/MyScriptBenchTests`
/// (the SDK never comes into AgathonLive's tests) and kept in the private corpus folder, served by the
/// payload the strokes make (`BenchServices.key`: the same key as the cached Mathpix reads). A line's
/// recognizer reads its strokes so far the same way. A payload never read is a read of nothing.
final class ReplayOnDeviceReader: OnDeviceMathReader, @unchecked Sendable {
    struct Read: Decodable { var latex: String; var ms: Double }

    let name = "replay"
    let reads: [String: Read]
    let brain: Brain
    private let lock = NSLock()
    private var _hits = 0
    private var _misses = 0

    var hits: Int { lock.withLock { _hits } }
    var misses: Int { lock.withLock { _misses } }

    init(file: URL, brain: Brain) throws {
        reads = try JSONDecoder().decode([String: Read].self, from: Data(contentsOf: file))
        self.brain = brain
    }

    func beginLine(mmPerUnit: Double) -> (any OnDeviceLine)? { Line(reader: self) }

    func read(_ strokes: [OnDeviceStroke], mmPerUnit: Double) async -> OnDeviceRead? {
        // a payload's own strokes are their key; the board's go through the payload first
        if mmPerUnit == OnDeviceTiming.payloadMmPerUnit { return lookup(BenchServices.key(strokes.map(\.x), strokes.map(\.y)), strokes.map(\.id)) }
        guard let payload = try? await brain.recognizerPayload(strokes.map { BrainStroke(id: $0.id, x: $0.x, y: $0.y) }) else { return miss() }
        return lookup(BenchServices.key(payload.strokes.x, payload.strokes.y), strokes.map(\.id))
    }

    private func lookup(_ key: String, _ ids: [String]) -> OnDeviceRead? {
        guard let r = reads[key] else { return miss() }
        lock.withLock { _hits += 1 }
        return OnDeviceRead(latex: r.latex, strokeIds: ids, ms: r.ms)
    }

    private func miss() -> OnDeviceRead? {
        lock.withLock { _misses += 1 }
        return nil
    }

    final class Line: OnDeviceLine, @unchecked Sendable {
        let reader: ReplayOnDeviceReader
        private let lock = NSLock()
        private var strokes: [OnDeviceStroke] = []

        init(reader: ReplayOnDeviceReader) {
            self.reader = reader
        }

        func add(_ stroke: OnDeviceStroke) {
            lock.withLock { strokes.append(stroke) }
        }

        func read() async -> OnDeviceRead? {
            let mine: [OnDeviceStroke] = lock.withLock { strokes }
            return await reader.read(mine, mmPerUnit: 1)
        }

        func end() {}
    }
}
