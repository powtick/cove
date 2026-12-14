// expect: H5=3 H6=0 H9=3 H14=3 H20=2   反对照：第三轮评审找到的绕过写法
import SwiftUI
struct BadV3: View {
  var body: some View {
    VStack {
      Text(verbatim: "完成！")
      Text(
        "已保存!"
      )
      Button(
        "发送 ✅") {}
      Text("a").foregroundStyle(Color(uiColor: .systemBlue))
      Text("b").foregroundStyle(Color(UIColor.systemRed))
      Text("c").tint(Color(nsColor: NSColor.systemPurple))
    }
  }
}
