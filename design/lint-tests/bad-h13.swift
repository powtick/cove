// expect: H5=0 H6=0 H9=0 H13=3 H14=4 H20=2   反对照：TextField 的标题就是占位提示
import SwiftUI
struct BadH13: View {
  @State var t = ""
  var body: some View {
    VStack {
      TextField("给 Claude Code 发消息", text: $t)
      TextField(text: $t, prompt: Text("写别的回答")) { Text("回答") }
      SecureField("配对码", text: $t)
    }
  }
}
