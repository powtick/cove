// expect: H5=0 H6=0 H9=0 H13=0 H14=2 H20=2   反对照：Swift 界面文字写成中文字面量
import SwiftUI
struct BadH14: View {
  var body: some View {
    VStack {
      Text("新会话")
      Button("关闭会话") {}
    }
  }
}
