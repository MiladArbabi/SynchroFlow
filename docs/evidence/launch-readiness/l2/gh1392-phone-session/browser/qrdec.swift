import CoreImage
import Foundation
let d = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
for a in CommandLine.arguments.dropFirst() { let i = CIImage(contentsOf: URL(fileURLWithPath: a))!; print((d.features(in: i).first as? CIQRCodeFeature)?.messageString ?? "NOT_READ") }
