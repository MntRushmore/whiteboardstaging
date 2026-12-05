import AgathonDesign
import AgathonLive
import AgathonMyScript
import SwiftUI

/// An admin's switch for the on-device reader on their own iPad (Account → On-device reader (test);
/// docs/ONDEVICE-READER.md): the server's choice (`LIVE_ONDEVICE_READER`, off until the MyScript contract
/// is signed), or off, shadow or first on this iPad. Applied to an admin's boards only, never a kid
/// profile's (`BoardScreenModel.attach`).
struct OnDeviceReaderPage: View {
    /// "" is the server's choice
    @AppStorage(OnDeviceSettings.overrideKey) private var choice = ""

    var body: some View {
        AreaPage("On-device reader (test)",
                 subtitle: "MyScript reads the handwriting on this iPad while it is written, so the tick can come as the pen lifts. On your boards only, on this iPad.") {
            AreaCard("On this iPad") {
                VStack(alignment: .leading, spacing: DS.Space.xs) {
                    SegmentedPicker(selection: $choice, options: [("", "Server"), ("off", "Off"), ("shadow", "Shadow"), ("first", "First")], onPaper: true)
                        .accessibilityIdentifier("ondevice.mode")
                    Text(Self.words(choice))
                        .dsFont(.caption)
                        .foregroundStyle(DS.Color.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Takes effect on the next board you open.")
                        .dsFont(.caption)
                        .foregroundStyle(DS.Color.inkSecondary)
                }
            }
            AreaCard("This iPad's reader") {
                Text(Self.status((OnDeviceReaders.shared as? PreparedOnDeviceReader)?.state))
                    .dsFont(.callout)
                    .foregroundStyle(DS.Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityIdentifier("ondevice.page")
    }

    static func status(_ state: PreparedOnDeviceReader.State?) -> String {
        switch state {
        case nil: return "No reader on this iPad. Every line goes to Mathpix."
        case .idle: return "Not started. The first board whose mode needs it fetches the licence from the server and downloads the recognition assets (about 14 MB); Mathpix reads meanwhile."
        case .preparing: return "Getting ready: the licence and the recognition assets. Mathpix reads meanwhile."
        case .ready: return "Ready. MyScript checks its licence online now and then."
        case let .failed(why): return "It could not start (\(why)). Mathpix reads every line; it tries again in a few minutes."
        }
    }

    static func words(_ choice: String) -> String {
        switch choice {
        case "off": return "Off: Mathpix reads every line, as before."
        case "shadow": return "Shadow: MyScript reads every line beside Mathpix and only counts whether they agree. Mathpix decides; nothing on the board changes."
        case "first": return "First: MyScript's read is used at once when it is sure (no call, no ink). Mathpix reads the rest; when the two disagree the tutor asks instead of ringing."
        default: return "The server decides (off until the owner turns it on)."
        }
    }
}
