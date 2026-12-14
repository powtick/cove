// expect: H20=0
import SwiftUI

struct ValidKeys: View {
  let name: String?
  let count: Int
  var body: some View {
    VStack {
      Text("New Session")
      Label("Read \(count) files", systemImage: "doc")
      Button(
        "Close Session"
      ) {}
      Text(String(localized: "task.title", defaultValue: "Task"))
      Text(NSLocalizedString("Search", comment: "Untranslated comment"))
      Text("Task \"\(name ?? "")\"")
      Text("\(name ?? "Guest") on \(String(count))")
      Text(verbatim: "Displayed literally")
      Text("main")
      Text(" ")
      Text("—")
      Text("\(count)")
      Text("\(count)%")
      Text("+\(count)")
      Text("−\(count)")
      Text("$ \(name ?? "")")
      // Button("Commented out")
      /* Text("Not a key") */
    }
    .navigationTitle("Saved")
    .accessibilityLabel("Reply to \(name ?? String(count))")
  }
}
