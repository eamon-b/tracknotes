// Prints the text Vision reads in a screenshot, one line each, then
// `colours=<n>`: how many distinct colours (4 bits a channel) the middle of the
// picture has, so a blank pane shows as a small number. For smoke.sh.
import AppKit
import Vision

guard CommandLine.arguments.count == 2,
  let image = NSImage(contentsOfFile: CommandLine.arguments[1]),
  let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
else {
  FileHandle.standardError.write("usage: screen-text <png>\n".data(using: .utf8)!)
  exit(2)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: cg).perform([request])
for observation in request.results ?? [] {
  if let line = observation.topCandidates(1).first { print(line.string) }
}

let side = 200
var pixels = [UInt8](repeating: 0, count: side * side * 4)
let middle = CGRect(
  x: cg.width / 10, y: cg.height * 2 / 5, width: cg.width * 7 / 10, height: cg.height * 2 / 5)
if let crop = cg.cropping(to: middle),
  let context = CGContext(
    data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
{
  context.interpolationQuality = .none
  context.draw(crop, in: CGRect(x: 0, y: 0, width: side, height: side))
}
var colours = Set<Int>()
for i in stride(from: 0, to: pixels.count, by: 4) {
  colours.insert(Int(pixels[i] >> 4) << 8 | Int(pixels[i + 1] >> 4) << 4 | Int(pixels[i + 2] >> 4))
}
print("colours=\(colours.count)")
