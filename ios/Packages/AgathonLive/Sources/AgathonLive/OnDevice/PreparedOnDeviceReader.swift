import Foundation

/// An on-device reader made only when it is first wanted (docs/ONDEVICE-READER.md): the app's MyScript
/// reader needs its licence from the server and its recognition assets downloaded first. Until `make`
/// has finished, it reads nothing (`beginLine` is nil: Mathpix reads, and the kid sees nothing of the
/// wait); asked for meanwhile, it starts `make` once in the background. A failure is retried after
/// `retryAfter`, never in a loop.
public final class PreparedOnDeviceReader: OnDeviceMathReader, @unchecked Sendable {
    public enum State: Equatable, Sendable {
        /// never asked for (nothing made, no licence asked for, no download)
        case idle
        case preparing
        case ready
        /// why it could not be made (the next try is after `retryAfter`)
        case failed(String)
    }

    public let name: String
    private let make: @Sendable () async throws -> any OnDeviceMathReader
    private let retryAfter: TimeInterval
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private var _inner: (any OnDeviceMathReader)?
    private var _state: State = .idle
    private var failedAt: Date?
    private var task: Task<Void, Never>?

    public init(name: String, retryAfter: TimeInterval = 300, now: @escaping @Sendable () -> Date = Date.init,
                make: @escaping @Sendable () async throws -> any OnDeviceMathReader) {
        self.name = name
        self.make = make
        self.retryAfter = retryAfter
        self.now = now
    }

    public var state: State { lock.withLock { _state } }
    /// The reader once made.
    public var inner: (any OnDeviceMathReader)? { lock.withLock { _inner } }

    public func prepare() {
        lock.withLock {
            guard _inner == nil, task == nil else { return }
            if let failedAt, now().timeIntervalSince(failedAt) < retryAfter { return }
            _state = .preparing
            task = Task.detached(priority: .utility) { [weak self, make] in
                let result: Result<any OnDeviceMathReader, Error>
                do { result = .success(try await make()) } catch { result = .failure(error) }
                self?.finish(result)
            }
        }
    }

    /// Waits for a preparation under way (the tests, the admin page).
    public func ready() async -> Bool {
        let t = lock.withLock { task }
        await t?.value
        return inner != nil
    }

    private func finish(_ result: Result<any OnDeviceMathReader, Error>) {
        lock.withLock {
            task = nil
            switch result {
            case let .success(reader):
                _inner = reader
                _state = .ready
                failedAt = nil
            case let .failure(error):
                _state = .failed(String(describing: error))
                failedAt = now()
            }
        }
    }

    public func beginLine(mmPerUnit: Double) -> (any OnDeviceLine)? {
        guard let inner else {
            prepare()
            return nil
        }
        return inner.beginLine(mmPerUnit: mmPerUnit)
    }

    public func read(_ strokes: [OnDeviceStroke], mmPerUnit: Double) async -> OnDeviceRead? {
        guard let inner else {
            prepare()
            return nil
        }
        return await inner.read(strokes, mmPerUnit: mmPerUnit)
    }
}
