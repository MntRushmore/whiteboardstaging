import Foundation

// The iPad's own handwriting reader (docs/ONDEVICE-READER.md): a maths recognizer that runs on the
// device (MyScript iink, in the AgathonMyScript package) and reads a line WHILE the kid writes it, so
// its LaTeX is there when the pen lifts. AgathonLive only knows this protocol: the SDK never comes in
// here or into its tests (a fake implements it there). The app registers the real one at launch
// (`OnDeviceReaders.shared`) as a `PreparedOnDeviceReader`: nothing of it exists until a board's mode
// asks for it, then its licence comes from the server (`OnDeviceLicensing`) and its recognition assets
// download (On-Demand Resources), while Mathpix reads as before.

/// One stroke for an on-device reader: its points, in a unit the reader is told the size of (page
/// units, or a recognizer payload's), each with its time.
public struct OnDeviceStroke: Sendable, Equatable {
    public var id: String
    public var x: [Double]
    public var y: [Double]
    /// per point, ms since the Unix epoch; empty when the stroke was never timed (the reader then
    /// times nothing: `-1`)
    public var t: [Double]

    public init(id: String, x: [Double], y: [Double], t: [Double] = []) {
        self.id = id
        self.x = x
        self.y = y
        self.t = t
    }
}

/// What an on-device reader read.
public struct OnDeviceRead: Sendable, Equatable {
    /// the line as LaTeX ("" when it read nothing)
    public var latex: String
    /// 0…1 when the reader gives one (MyScript's maths recognizer does not)
    public var confidence: Double?
    /// the strokes it read, in the order they came (a line's); empty for a one-off read
    public var strokeIds: [String]
    /// how long the reader took to have it after its last stroke came in (ms)
    public var ms: Double

    public init(latex: String, confidence: Double? = nil, strokeIds: [String] = [], ms: Double = 0) {
        self.latex = latex
        self.confidence = confidence
        self.strokeIds = strokeIds
        self.ms = ms
    }
}

/// A maths recognizer on the device.
public protocol OnDeviceMathReader: AnyObject, Sendable {
    /// "myscript"
    var name: String { get }
    /// A recognizer for one line, fed stroke by stroke as the kid writes (off the main thread). Nil when
    /// the reader cannot run (no licence, no assets, the engine refused). `mmPerUnit`: the size of one
    /// unit of the strokes' coordinates on the glass.
    func beginLine(mmPerUnit: Double) -> (any OnDeviceLine)?
    /// A whole line at once (a line the loop did not see being written, or ink grouped another way).
    func read(_ strokes: [OnDeviceStroke], mmPerUnit: Double) async -> OnDeviceRead?
    /// The reader is about to be wanted (a board's mode is not off): get ready in the background. Returns
    /// at once. Most readers are always ready.
    func prepare()
}

public extension OnDeviceMathReader {
    func prepare() {}
}

/// One line's recognizer. Strokes go in as they land; the read is the recognizer's after all of them.
public protocol OnDeviceLine: AnyObject, Sendable {
    /// Adds a finished stroke. Returns at once: recognition runs on the reader's own queue.
    func add(_ stroke: OnDeviceStroke)
    /// The read once every stroke added so far is recognized (nil: the recognizer failed).
    func read() async -> OnDeviceRead?
    /// The line is done with: its recognizer is released.
    func end()
}

/// The app's on-device reader.
public enum OnDeviceReaders {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var reader: (any OnDeviceMathReader)?

    /// Registered at launch by the app when the reader can run there (the licence and the assets are
    /// inside it); nil otherwise, and in tests unless a test sets one. Nothing of the reader runs (no
    /// engine, no licence check) until a board's mode asks for it.
    public static var shared: (any OnDeviceMathReader)? {
        get { lock.withLock { reader } }
        set { lock.withLock { reader = newValue } }
    }
}

/// How a board uses the on-device reader. The server says (GET /api/live/recognize's `onDevice`,
/// `LIVE_ONDEVICE_READER`, off when unset); an admin may override it on their own iPad (Account).
public enum OnDeviceMode: String, Codable, Sendable, CaseIterable, Equatable {
    /// Mathpix reads every line, as before; the on-device reader is never started
    case off
    /// the on-device reader reads every line beside Mathpix and the agreement is logged; Mathpix decides
    case shadow
    /// the on-device read is the line's reading at once when it is sure; Mathpix reads the rest, and when
    /// both read a line and disagree the tutor asks ("Is this right?") instead of ringing
    case first

    public init(lenient raw: String?) {
        self = OnDeviceMode(rawValue: (raw ?? "").trimmingCharacters(in: .whitespaces).lowercased()) ?? .off
    }
}

/// The admin's override, per iPad (Account → On-device reader (test)). UserDefaults; the app applies it
/// only to an admin's boards (`LiveLoop.setOnDeviceOverride`), never a kid profile's.
public enum OnDeviceSettings {
    public static let overrideKey = "onDevice.override"

    nonisolated(unsafe) public static var defaults = UserDefaults.standard

    /// nil: the server decides
    public static var override: OnDeviceMode? {
        get { defaults.string(forKey: overrideKey).flatMap(OnDeviceMode.init(rawValue:)) }
        set { defaults.set(newValue?.rawValue, forKey: overrideKey) }
    }
}
