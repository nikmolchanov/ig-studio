// Renders one line of on-screen text as a transparent PNG with the system font (SF Pro).
// The app compiles it once with swiftc; ffmpeg then overlays the image, so no ffmpeg text filters are needed.
// Usage: render-text <out.png> <width> <font size> <caption|title> <text>
import AppKit

let args = CommandLine.arguments
guard args.count == 6, let width = Double(args[2]), let size = Double(args[3]) else {
  FileHandle.standardError.write("usage: render-text <out.png> <width> <size> <caption|title> <text>\n".data(using: .utf8)!)
  exit(2)
}
let (out, style, text) = (args[1], args[4], args[5])
let title = style == "title"
let paragraph = NSMutableParagraphStyle()
paragraph.alignment = .center
let shadow = NSShadow()
// A soft, tight shadow: a wide dark halo makes the letters look bolder than they are.
shadow.shadowColor = NSColor.black.withAlphaComponent(0.45)
shadow.shadowBlurRadius = CGFloat(size * 0.1)
shadow.shadowOffset = NSSize(width: 0, height: -size * 0.04)
let attributes: [NSAttributedString.Key: Any] = [
  // Medium, picked by the user over semibold and heavier, which read as too bold over the footage.
  .font: NSFont.systemFont(ofSize: CGFloat(size), weight: .medium),
  .foregroundColor: NSColor.white,
  .paragraphStyle: paragraph,
  .shadow: shadow,
]
let string = NSAttributedString(string: text, attributes: attributes)
let pad = CGFloat(size * 0.6)
let textWidth = CGFloat(width) - pad * 2
let box = string.boundingRect(with: NSSize(width: textWidth, height: 10_000), options: [.usesLineFragmentOrigin, .usesFontLeading])
let height = ceil(box.height + pad * 2)
guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width), pixelsHigh: Int(height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { exit(1) }
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
if !title {
  // Speech captions sit on a soft dark band so they read over bright sky and sea.
  let band = NSRect(x: (CGFloat(width) - box.width) / 2 - pad * 0.6, y: pad * 0.4, width: box.width + pad * 1.2, height: box.height + pad * 1.2)
  NSColor.black.withAlphaComponent(0.45).setFill()
  NSBezierPath(roundedRect: band, xRadius: pad * 0.5, yRadius: pad * 0.5).fill()
}
string.draw(with: NSRect(x: pad, y: pad, width: textWidth, height: box.height), options: [.usesLineFragmentOrigin, .usesFontLeading])
NSGraphicsContext.restoreGraphicsState()
guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: out))
