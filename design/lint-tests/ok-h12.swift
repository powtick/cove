// expect: H5=0 H6=0 H9=0 H12=0   正对照：纯灰和非绿色值；参数标签 green: 本身不算
import SwiftUI
struct OkH12: View {
  var body: some View {
    Text("a").foregroundStyle(Color("Text"))
  }
}
let ink = 0x0D0D0D
let indigo = 0x4250C8
