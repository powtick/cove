// expect: H5=0 H6=0 H9=0 H12=0   正对照：色板文件里定义成功、新增、代码高亮的语义绿色、文件栏 git 标记的绿色和资源占用的绿色
import SwiftUI
enum OkH12Palette {
  static let ok = Color(red: 46 / 255, green: 158 / 255, blue: 91 / 255)
  static let diffAdd = 0x3FB950
  static let synString = 0x7EC699
  static let resLow = 0x5BC88A
  static let gitAdd = 0x5BC88A
}
