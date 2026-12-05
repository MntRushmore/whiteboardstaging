import AgathonLive
import Foundation
import libiink
import os

/// MyScript iink's maths Recognizer as the iPad's on-device reader (docs/ONDEVICE-READER.md).
///
/// - One engine for the app, made the first time a line is read (never at launch: with the mode `off`
///   nothing of the SDK runs, and it makes no licence check). The certificate comes from the server at
///   run time and the `math2` recognition assets from On-Demand Resources (`MyScriptSupply`), or, for
///   the tests and the bench, from files.
/// - One `Math` Recognizer per line being written, fed the kid's strokes as they land; its read (the
///   JIIX's LaTeX label) once it is idle.
/// - Every SDK call on one serial queue, off the main thread; recognition itself runs on the engine's
///   one recognition thread (`max-recognition-thread-count` 1, as MyScript advises for incremental ink).
public struct MyScriptFailure: Error, CustomStringConvertible, Equatable {
    public var reason: String
    public var description: String { reason }
}

public final class MyScriptReader: OnDeviceMathReader, @unchecked Sendable {
    static let log = Logger(subsystem: "app.agathon.ios", category: "myscript")

    public let name = "myscript"
    /// the licence (MyScript's certificate bytes, from the developer portal's MyCertificate.c)
    let certificate: Data
    /// the folder holding `conf/math2.conf` and `resources/math/`
    let assets: URL
    /// extra engine configuration, applied after the defaults (the bench's grammar trials)
    let extra: [String: String]
    let queue = DispatchQueue(label: "app.agathon.myscript", qos: .userInitiated)
    private var engine: IINKEngine?
    private let state = NSLock()
    private var _failure: String?
    /// why the engine could not start or read, once it has failed (the admin page shows it)
    public var failure: String? {
        get { state.withLock { _failure } }
        set { state.withLock { _failure = newValue } }
    }
    private var _engineFailed = false
    var engineFailed: Bool {
        get { state.withLock { _engineFailed } }
        set { state.withLock { _engineFailed = newValue } }
    }

    public init(certificate: Data, assets: URL, extra: [String: String] = [:]) {
        self.certificate = certificate
        self.assets = assets
        self.extra = extra
    }

    /// The assets' folder name (in the app: an On-Demand Resources tag's, `MyScriptAssets`).
    public static let assetsFolder = "recognition-assets"

    /// Whether `folder` holds the math2 assets.
    public static func hasAssets(_ folder: URL) -> Bool {
        FileManager.default.fileExists(atPath: folder.appendingPathComponent("conf/math2.conf").path)
            && FileManager.default.fileExists(atPath: folder.appendingPathComponent("resources/math/math-sr.res").path)
    }

    /// Starts the engine now (the licence checked, the assets loaded), off the main thread; throws why it
    /// could not. The app's reader is made only once this has worked.
    public func start() async throws {
        let ok: Bool = await withCheckedContinuation { cont in
            queue.async { cont.resume(returning: self.engineNow() != nil) }
        }
        if !ok { throw MyScriptFailure(reason: failure ?? "the engine did not start") }
    }

    public static func fromFiles(certificate: URL, assets: URL, extra: [String: String] = [:]) -> MyScriptReader? {
        guard let data = try? Data(contentsOf: certificate), !data.isEmpty, hasAssets(assets) else { return nil }
        return MyScriptReader(certificate: data, assets: assets, extra: extra)
    }

    // MARK: - the engine (on `queue`)

    func engineNow() -> IINKEngine? {
        dispatchPrecondition(condition: .onQueue(queue))
        if let engine { return engine }
        if engineFailed { return nil }
        guard let e = IINKEngine(certificate: certificate) else {
            engineFailed = true
            failure = "the licence was refused"
            Self.log.error("myscript: the engine refused the certificate")
            return nil
        }
        do {
            let conf = e.configuration
            let search = [assets.appendingPathComponent("conf").path]
            try conf.set(stringArray: search, forKey: "configuration-manager.search-path")
            try conf.set(stringArray: search, forKey: "recognizer.configuration-manager.search-path")
            try conf.set(string: NSTemporaryDirectory(), forKey: "content-package.temp-folder")
            try conf.set(number: 1, forKey: "max-recognition-thread-count")
            try conf.set(string: "math2", forKey: "recognizer.math.configuration.bundle")
            try conf.set(string: "standard", forKey: "recognizer.math.configuration.name")
            // the LaTeX label, and nothing heavy beside it
            try conf.set(boolean: true, forKey: "export.jiix.math-label")
            try conf.set(boolean: false, forKey: "export.jiix.strokes")
            try conf.set(boolean: false, forKey: "export.jiix.glyphs")
            try conf.set(boolean: false, forKey: "export.jiix.primitives")
            try conf.set(boolean: false, forKey: "export.jiix.bounding-box")
            for (k, v) in extra.sorted(by: { $0.key < $1.key }) {
                if let n = Double(v) { try conf.set(number: n, forKey: k) }
                else if v == "true" || v == "false" { try conf.set(boolean: v == "true", forKey: k) }
                else if v.contains("|") { try conf.set(stringArray: v.components(separatedBy: "|"), forKey: k) }
                else { try conf.set(string: v, forKey: k) }
            }
        } catch {
            engineFailed = true
            failure = "the configuration failed: \(error.localizedDescription)"
            Self.log.error("myscript: configuration failed: \(error.localizedDescription, privacy: .public)")
            return nil
        }
        engine = e
        return e
    }

    func makeRecognizer(mmPerUnit: Double) -> IINKRecognizer? {
        dispatchPrecondition(condition: .onQueue(queue))
        guard let engine = engineNow() else { return nil }
        let scale = Float(max(mmPerUnit, 0.001))
        do {
            return try engine.createRecognizer(scaleX: scale, scaleY: scale, type: "Math")
        } catch {
            failure = "no recognizer: \(error.localizedDescription)"
            Self.log.error("myscript: createRecognizer failed: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    // MARK: - OnDeviceMathReader

    public func beginLine(mmPerUnit: Double) -> (any OnDeviceLine)? {
        // the licence was refused or the assets are broken: no line recognizers, ever
        if engineFailed { return nil }
        return MyScriptLine(reader: self, mmPerUnit: mmPerUnit)
    }

    public func read(_ strokes: [OnDeviceStroke], mmPerUnit: Double) async -> OnDeviceRead? {
        guard !strokes.isEmpty else { return nil }
        return await withCheckedContinuation { (done: CheckedContinuation<OnDeviceRead?, Never>) in
            queue.async {
                let started = DispatchTime.now()
                guard let rec = self.makeRecognizer(mmPerUnit: mmPerUnit) else { return done.resume(returning: nil) }
                for s in strokes { Self.send(s, to: rec) }
                rec.waitForIdle()
                let latex = Self.latex(of: rec)
                done.resume(returning: latex.map { OnDeviceRead(latex: $0, strokeIds: strokes.map(\.id), ms: Self.ms(since: started)) })
            }
        }
    }

    // MARK: - ink in, LaTeX out (on `queue`)

    /// One stroke as pointer events: down, moves, up, with its times (or -1).
    static func send(_ s: OnDeviceStroke, to rec: IINKRecognizer) {
        let n = min(s.x.count, s.y.count)
        guard n > 0 else { return }
        var events: [IINKPointerEvent] = []
        events.reserveCapacity(max(n, 2))
        func t(_ i: Int) -> Int64 { i < s.t.count ? Int64(s.t[i].rounded()) : -1 }
        for i in 0..<n {
            let type: IINKPointerEventType = i == 0 ? .down : .move
            events.append(IINKPointerEvent(eventType: type, x: Float(s.x[i]), y: Float(s.y[i]), t: t(i), f: 0.5, tilt: -1, orientation: -10,
                                           pointerType: .pen, pointerId: 0))
        }
        // a dot is a down and an up in the same place
        events.append(IINKPointerEvent(eventType: .up, x: Float(s.x[n - 1]), y: Float(s.y[n - 1]), t: t(n - 1), f: 0.5, tilt: -1, orientation: -10,
                                       pointerType: .pen, pointerId: 0))
        do {
            try events.withUnsafeMutableBufferPointer { buf in
                try rec.pointerEvents(buf.baseAddress!, count: buf.count)
            }
        } catch {
            log.error("myscript: pointer events refused: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// The recognizer's read as LaTeX: its JIIX's label (`$…$` taken off), "" when it read nothing.
    static func latex(of rec: IINKRecognizer) -> String? {
        guard let jiix = try? rec.result(mimeType: .JIIX) else { return nil }
        return label(jiix: jiix)
    }

    /// The LaTeX label of a JIIX result: the top block's `label`, else the first one found.
    static func label(jiix: String) -> String {
        guard let data = jiix.data(using: .utf8), let root = try? JSONSerialization.jsonObject(with: data) else { return "" }
        func find(_ v: Any) -> String? {
            if let d = v as? [String: Any] {
                if let l = d["label"] as? String { return l }
                for key in ["expressions", "lines", "items", "elements", "children"] {
                    if let arr = d[key] as? [Any] { for e in arr { if let l = find(e) { return l } } }
                }
            } else if let arr = v as? [Any] {
                for e in arr { if let l = find(e) { return l } }
            }
            return nil
        }
        return clean(find(root) ?? "")
    }

    /// `$…$` off, spaces tidied.
    static func clean(_ label: String) -> String {
        var s = label.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasPrefix("$") { s.removeFirst() }
        while s.hasSuffix("$") { s.removeLast() }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func ms(since t: DispatchTime) -> Double {
        Double(DispatchTime.now().uptimeNanoseconds - t.uptimeNanoseconds) / 1e6
    }
}

/// One line's Recognizer: made on the reader's queue with the line's first stroke, released by `end`.
final class MyScriptLine: OnDeviceLine, @unchecked Sendable {
    let reader: MyScriptReader
    let mmPerUnit: Double
    /// touched only on the reader's queue
    private var recognizer: IINKRecognizer?
    private var ended = false
    private var ids: [String] = []
    private var lastAdded = DispatchTime.now()

    init(reader: MyScriptReader, mmPerUnit: Double) {
        self.reader = reader
        self.mmPerUnit = mmPerUnit
    }

    func add(_ stroke: OnDeviceStroke) {
        reader.queue.async { [self] in
            guard !ended else { return }
            if recognizer == nil { recognizer = reader.makeRecognizer(mmPerUnit: mmPerUnit) }
            guard let rec = recognizer else { return }
            ids.append(stroke.id)
            lastAdded = DispatchTime.now()
            MyScriptReader.send(stroke, to: rec)
        }
    }

    func read() async -> OnDeviceRead? {
        await withCheckedContinuation { (done: CheckedContinuation<OnDeviceRead?, Never>) in
            reader.queue.async { [self] in
                guard !ended, let rec = recognizer else { return done.resume(returning: nil) }
                rec.waitForIdle()
                let latex = MyScriptReader.latex(of: rec)
                done.resume(returning: latex.map { OnDeviceRead(latex: $0, strokeIds: ids, ms: MyScriptReader.ms(since: lastAdded)) })
            }
        }
    }

    func end() {
        reader.queue.async { [self] in
            ended = true
            recognizer = nil
        }
    }
}
