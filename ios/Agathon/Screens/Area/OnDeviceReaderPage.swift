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
            AreaCard("This build") {
                Text(OnDeviceReaders.shared == nil
                     ? "No reader in this build: it was made without MyScript's licence and assets (scripts/ios-myscript-setup.sh). Every line goes to Mathpix."
                     : "The reader is in this build. It starts the first time a board's mode needs it; MyScript checks its licence online then.")
                    .dsFont(.callout)
                    .foregroundStyle(DS.Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let failure = (OnDeviceReaders.shared as? MyScriptReader)?.failure {
                    Text("It failed: \(failure).")
                        .dsFont(.caption)
                        .foregroundStyle(DS.Color.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityIdentifier("ondevice.page")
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
