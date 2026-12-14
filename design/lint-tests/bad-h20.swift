// expect: H20=8
import SwiftUI

struct MissingKeys: View {
  let name: String
  var body: some View {
    VStack {
      Text("Unregistered")
      Label("Read \(name) folders", systemImage: "folder")
      Button(
        "Unregistered action"
      ) {}
      Text(String(
        localized: "unknown.title", defaultValue: "Saved"
      ))
      Text(NSLocalizedString("Missing lookup", comment: "Search"))
      Text("-")
    }
    .navigationTitle("Unregistered title")
    .accessibilityLabel("Ask \(name.uppercased())")
  }
}
