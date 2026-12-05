import AgathonBrain
import AgathonKit
import AgathonLive
import Foundation
import Testing
@testable import AgathonMyScript

/// The MyScript reader: its JIIX parsing and its refusal without a licence always; with the licence
/// (`AGATHON_MYSCRIPT_CERT` and `AGATHON_MYSCRIPT_ASSETS`: scripts/ios-myscript-bench.sh passes them,
/// never committed), a synthetic hand — the tutor's own handwriting, from the brain — read line by
/// line and stroke by stroke. Never children's ink here (that is the private bench's, `MyScriptBenchTests`).
@Suite(.serialized)
struct MyScriptReaderTests {
    @Test func theLabelIsTheJIIXsLaTeX() {
        #expect(MyScriptReader.label(jiix: #"{"type":"Math","label":"$2x+3=11$","expressions":[]}"#) == "2x+3=11")
        #expect(MyScriptReader.label(jiix: #"{"type":"Raw Content","elements":[{"type":"Math","label":"$$x = 4$$"}]}"#) == "x = 4")
        #expect(MyScriptReader.label(jiix: #"{"type":"Math","expressions":[{"type":"=","label":"y=2"}]}"#) == "y=2")
        #expect(MyScriptReader.label(jiix: #"{"type":"Math","expressions":[]}"#) == "")
        #expect(MyScriptReader.label(jiix: "not json") == "")
    }

    @Test func noLicenceNoReader() throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("myscript-none-\(UUID().uuidString)")
        #expect(MyScriptReader.fromFiles(certificate: tmp.appendingPathComponent("myscript.cert"), assets: tmp) == nil)
    }

    /// The app's reader without a licence on offer (the server's switch off for this user): it reads
    /// nothing, says why, and never touches the SDK.
    @Test func theAppsReaderWithNoLicenceOnOfferReadsNothing() async throws {
        let api = APIClient(baseURL: URL(string: "http://127.0.0.1:9")!, token: { nil }) // signed out: no request is made
        let reader = MyScriptSupply.reader(api: api, store: NoStore())
        #expect(reader.state == .idle, "nothing is asked for until a board wants it")
        #expect(reader.beginLine(mmPerUnit: 0.2) == nil, "not ready: Mathpix reads")
        #expect(await reader.ready() == false)
        guard case .failed = reader.state else { Issue.record("\(reader.state)"); return }
    }

    struct NoStore: OnDeviceLicenceStore {
        func load() -> OnDeviceLicence? { nil }
        func save(_ licence: OnDeviceLicence) {}
    }

    /// The licence and assets from the bench's environment, when given.
    static func licensed(extra: [String: String] = [:]) -> MyScriptReader? {
        let env = ProcessInfo.processInfo.environment
        guard let cert = env["AGATHON_MYSCRIPT_CERT"], let assets = env["AGATHON_MYSCRIPT_ASSETS"] else { return nil }
        return MyScriptReader.fromFiles(certificate: URL(fileURLWithPath: cert), assets: URL(fileURLWithPath: assets), extra: extra)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["AGATHON_MYSCRIPT_CERT"] != nil, "needs the licence (scripts/ios-myscript-bench.sh)"))
    func aSyntheticHandIsReadWholeAndStrokeByStroke() async throws {
        let reader = try #require(Self.licensed(), "the licence or the assets are missing")
        let brain = Brain()
        try await brain.load()
        for latex in ["2x+3=11", "x=4", "3\\times 4=12", "\\frac{3}{4}+\\frac{1}{4}=1", "y=2x-5"] {
            let hand = try await brain.layoutHandwriting(HandwritingRequest(steps: [latex], size: 40, seed: 7))
            let strokes = (hand.plan?.lines.first?.strokes ?? []).sorted { $0.order < $1.order }.enumerated().map { k, s in
                OnDeviceStroke(id: "s\(k)", x: s.points.map(\.x), y: s.points.map(\.y))
            }
            try #require(!strokes.isEmpty)
            // the tutor's hand at 40 units a glyph: 0.2 mm a unit is an 8 mm glyph
            let whole = try #require(await reader.read(strokes, mmPerUnit: 0.2), "\(reader.failure ?? "no read")")
            let line = try #require(reader.beginLine(mmPerUnit: 0.2))
            var perStroke: [Double] = []
            var last: OnDeviceRead?
            for s in strokes {
                line.add(s)
                last = await line.read()
                perStroke.append(last?.ms ?? -1)
            }
            line.end()
            let same = await OnDeviceAgreement.agree(whole.latex, latex, brain: brain)
            print("MYSCRIPT synthetic \(latex) → whole \(whole.latex) (\(Int(whole.ms)) ms), stroke by stroke \(last?.latex ?? "-"), per stroke max \(Int(perStroke.max() ?? 0)) ms")
            #expect(same, "\(latex) read as \(whole.latex)")
            let strokeByStroke = await OnDeviceAgreement.agree(last?.latex ?? "", whole.latex, brain: brain)
            #expect(last?.latex == whole.latex || strokeByStroke)
        }
    }
}
