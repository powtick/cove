// expect: H5=4 H6=4 H9=3 H14=2 H20=2   反对照
import SwiftUI
struct Bad: View {
  @State var x = false
  var body: some View {
    VStack {
      Text("完成了！").foregroundStyle(
        .blue)                                                  // H5 跨行彩色；H9 感叹号
      Text("ok").font(.system(size: 13))                        // H5 写死字号
      Text("c").background(Color(red: 0.1, green: 0.2, blue: 0.3))  // H5 裸色值
      Text("d").foregroundColor(.orange)                       // H5 系统彩色
      Button("发送 🚀") { withAnimation(.easeIn) { x.toggle() } }  // H9 emoji；H6 ease-in；H6 没登记
      Text("e").animation(.easeOut(duration: 0.2), value: x)   // motion: Conversation ↔ terminal
      Text("f").animation(.smooth, value: x)                   // motion: A made-up event
    }
  }
  func showToast() {}                                          // H9 toast
}
