import AgathonBrain
import AgathonKit
import AgathonLive
import AgathonMyScript
import AgathonStore
import SwiftUI

@main
struct AgathonApp: App {
    /// Auth, the API and the repositories, made once (AgathonKit).
    @State private var backend: AgathonBackend
    /// Agathon Unlimited in the App Store (AgathonStore): its transaction listener starts at launch.
    @State private var planStore: PlanStore
    /// the maths engine was warmed in this process (at the first signed-in launch)
    @MainActor private static var engineWarmed = false

    init() {
        let backend = AgathonBackend(release: AppConfig.release)
        _backend = State(initialValue: backend)
        _planStore = State(initialValue: PlanStore(backend: backend))
        // The on-device reader (docs/ONDEVICE-READER.md). Nothing of it runs until a board's mode (the
        // server's, or an admin's) turns it on; then its licence comes from the server and its assets
        // download (On-Demand Resources) while Mathpix reads.
        OnDeviceReaders.shared = MyScriptSupply.reader(api: backend.api)
    }

    var body: some Scene {
        WindowGroup {
            Group {
                #if DEBUG
                if BrainLab.isRequested { BrainLabView() } else { RootView() }
                #else
                RootView()
                #endif
            }
            .designGalleryOnLaunch() // `-designGallery` (Debug): the design system's gallery, ios/Agathon/Debug
            #if DEBUG
            .billingScreenOnLaunch() // `-billingScreen …` (Debug): ios/Agathon/Debug/BillingLabView.swift
            .debugWindow() // `-windowWidth 507` (Debug): a Split View-sized window, ios/Agathon/Debug/DebugWindow.swift
            #endif
            .macWindowMinimum() // the iPad app on a Mac: a window never too small for the board and Ask
            .environment(backend)
            .environment(planStore)
            .task {
                backend.auth.start()
                planStore.start()
                #if DEBUG
                await MacDrive.signInIfAsked(backend) // `-macSignIn` (Debug/MacDrive.swift)
                #endif
            }
            // A new account (sign-in, a family switch): its plan, and any transaction left unrecorded.
            .task(id: backend.auth.userId) {
                planStore.resetForNewAccount()
                guard backend.auth.userId != nil else { return }
                // The maths engine ready before the first board (docs/IPAD-SPEED.md): loading brain.js
                // and mathjs's first-use build (`warmUp`, ~0.3 s on an M4, ~0.8 s on an A13) otherwise
                // land on the first board's open and its first ticks. Off the main thread (the brain is
                // an actor), at low priority, once per process.
                if !Self.engineWarmed {
                    Self.engineWarmed = true
                    Task.detached(priority: .utility) {
                        _ = try? await Brain.shared.load()
                        _ = try? await Brain.shared.warmUp()
                    }
                }
                await backend.auth.refreshUserMetadata() // an admin's switches (the picture tutor's default)
                await planStore.refreshPlan()
                await planStore.retryUnfinished()
            }
            // The site has no dark theme; the native screens around it match it.
            .preferredColorScheme(.light)
        }
    }
}
