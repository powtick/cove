// expect: H5=0 H6=0 H9=0 H13=0   正对照：空标题 + accessibilityLabel；搜索框可以写「搜索」
import SwiftUI
struct OkH13: View {
  @State var t = ""
  var body: some View {
    VStack {
      TextField("", text: $t, axis: .vertical).accessibilityLabel("Message")
      List { Text("a") }.searchable(text: $t, prompt: Text("Search"))
      // TextField("注释里的不算", text: $t)
    }
  }
}
