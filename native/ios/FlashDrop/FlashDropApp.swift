import SwiftUI

@main
struct FlashDropApp: App {
    var body: some Scene {
        WindowGroup { WebHost().ignoresSafeArea() }
    }
}
