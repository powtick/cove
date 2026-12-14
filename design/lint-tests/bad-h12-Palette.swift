// expect: H5=0 H6=0 H9=0 H12=3   反对照：色板文件里也不能把绿色用在骨架色上，名字以 git 开头的词（github）不算 git 标记
import SwiftUI
enum BadH12Palette {
  static let accent = 0x19635D
  static let page = Color(red: 230 / 255, green: 234 / 255, blue: 233 / 255)
  static let github = 0x2E7A4E
}
