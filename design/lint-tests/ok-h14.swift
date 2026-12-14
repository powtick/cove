// expect: H5=0 H6=0 H9=0 H13=0 H14=0   正对照：英文 key，中文只在注释和豁免行里
import SwiftUI
struct OkH14: View {
  var body: some View {
    VStack {
      Text("New Session") // 中文写在 design/strings/（生成 Localizable.xcstrings）
      /* 关闭会话 */
      Button("Close Session") {}
      // design-lint: allow H14 演示豁免
      Text(verbatim: "示意")
    }
  }
}
