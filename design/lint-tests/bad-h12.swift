// expect: H5=3 H6=0 H9=0 H12=4   反对照：绿色，色板文件之外的写法
import SwiftUI
struct BadH12: View {
  var body: some View {
    VStack {
      Text("a").foregroundStyle(.mint)
      Rectangle().fill(Color("Accent"))
    }
  }
}
let accent = 0x19635D
let page = Color(red: 230 / 255, green: 234 / 255, blue: 233 / 255)
let ok = UIColor.systemGreen
