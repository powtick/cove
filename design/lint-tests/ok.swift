// expect: H5=0 H6=0 H9=0   正对照：这些写法都应该通过
import SwiftUI
struct Row: View {
  @Binding var selected: Bool
  var body: some View {
    VStack(spacing: Theme.rowGap) {
      Text("Allowed once").font(.rowDetail).foregroundStyle(Color("text2"))
      Text("x").animation(nil, value: selected)              // 关掉动画不用登记
      // motion: Question card / permission card appearing
      AskCard().transition(.move(edge: .bottom))               // 候选（0（待对稿…）允许
      Text("y").foregroundStyle(.secondary)                    // 语义样式不是彩色
    }
  }
}
