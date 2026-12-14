// expect: H5=0 H6=0 H9=0   正对照：块注释、跨行关闭动画、换行的普通文案
import SwiftUI
struct OkV3: View {
  @State var face = 0
  var body: some View {
    /* TODO: showToast was removed here
       /* 嵌套注释里写 Text("好！") 也不算 */ */
    List {
      Text(verbatim: "abc-123")
      Text(
        "Saved"
      )
      Text("Link http://x.y/z").foregroundStyle(Color("text2"))
    }
    .animation(
      nil,
      value: face
    )
  }
}
