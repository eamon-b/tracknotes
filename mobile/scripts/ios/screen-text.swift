// Prints the text Vision reads in a screenshot, one line each, then its
// `size=<w>x<h>`, and writes 400 x 400 samples of it (RGB bytes) to <grid>.
// screen-rules.js judges both, for smoke.sh.
import AppKit
import Vision

guard CommandLine.arguments.count == 3,
  let image = NSImage(contentsOfFile: CommandLine.arguments[1]),
  let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
else {
  FileHandle.standardError.write("usage: screen-text <png> <grid>\n".data(using: .utf8)!)
  exit(2)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: cg).perform([request])
for observation in request.results ?? [] {
  if let line = observation.topCandidates(1).first { print(line.string) }
}

print("size=\(cg.width)x\(cg.height)")

let side = 400
var pixels = [UInt8](repeating: 0, count: side * side * 4)
guard
  let context = CGContext(
    data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
else { exit(1) }
context.interpolationQuality = .none
context.draw(cg, in: CGRect(x: 0, y: 0, width: side, height: side))
context.flush()
var grid = Data(capacity: side * side * 3)
for i in stride(from: 0, to: pixels.count, by: 4) { grid.append(contentsOf: pixels[i..<i + 3]) }
try grid.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
