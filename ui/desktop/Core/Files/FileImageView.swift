import AppKit

/// Keep the selection in image coordinates so resizing the panel cannot shift the crop.
final class FileImageView: NSImageView {
    private var scale: CGFloat = 1
    private var origin = NSPoint.zero
    private var anchor: NSPoint?
    private var crop: NSRect?

    func zoom(_ factor: CGFloat) {
        scale = factor == 1 ? 1 : min(12,max(0.25,scale * factor))
        if factor == 1 { origin = .zero }
        needsDisplay = true
    }
    private var destination: NSRect {
        guard let size = image?.size, size.width > 0, size.height > 0 else { return .zero }
        let ratio = min(bounds.width / size.width,bounds.height / size.height) * scale
        let width = size.width * ratio, height = size.height * ratio
        return NSRect(x: bounds.midX - width / 2 + origin.x, y: bounds.midY - height / 2 + origin.y,width:width,height:height)
    }
    override func draw(_ dirtyRect: NSRect) {
        let rect = destination
        guard !rect.isEmpty, let image else { return }
        image.draw(in:rect,from:.zero,operation:.sourceOver,fraction:1,respectFlipped:true,hints:nil)
        if let crop {
            let r = rect.width / image.size.width
            let y = isFlipped ? image.size.height - crop.maxY : crop.minY
            let region = NSRect(x:rect.minX + crop.minX * r,y:rect.minY + y * r,width:crop.width * r,height:crop.height * r)
            NSColor.selectedContentBackgroundColor.withAlphaComponent(0.16).setFill()
            region.fill()
            NSColor.selectedContentBackgroundColor.setStroke()
            NSBezierPath(rect:region).stroke()
        }
    }
    override func mouseDown(with event: NSEvent) {
        crop = nil
        anchor = convert(event.locationInWindow,from:nil)
        needsDisplay = true
    }
    override func mouseDragged(with event: NSEvent) {
        let rect = destination
        guard let anchor, !rect.isEmpty, let image else { return }
        let p = convert(event.locationInWindow,from:nil)
        let box = NSRect(x:min(p.x,anchor.x),y:min(p.y,anchor.y),width:abs(p.x-anchor.x),height:abs(p.y-anchor.y)).intersection(rect)
        guard box.width > 2, box.height > 2 else { crop = nil; needsDisplay = true; return }
        let k = image.size.width / rect.width
        let y = isFlipped ? rect.maxY - box.maxY : box.minY - rect.minY
        crop = NSRect(x:(box.minX - rect.minX)*k,y:y*k,width:box.width*k,height:box.height*k)
        needsDisplay = true
    }
    override func scrollWheel(with event: NSEvent) {
        guard scale > 1 else { super.scrollWheel(with:event); return }
        let dx = max(0,(destination.width - bounds.width)/2)
        let dy = max(0,(destination.height - bounds.height)/2)
        origin.x = min(dx,max(-dx,origin.x + event.scrollingDeltaX))
        origin.y = min(dy,max(-dy,origin.y + (isFlipped ? event.scrollingDeltaY : -event.scrollingDeltaY)))
        needsDisplay = true
    }
    func attachment(name: String) -> PromptImage? {
        guard let image else { return nil }
        guard let crop else { return PromptImage.encode(image,name:name) }
        let factor = min(1, PromptImage.maximumDimension / max(crop.width, crop.height))
        let section = NSImage(size:NSSize(width:max(1,crop.width * factor),height:max(1,crop.height * factor)))
        section.lockFocus()
        image.draw(in:NSRect(origin:.zero,size:section.size),from:crop,operation:.copy,fraction:1)
        section.unlockFocus()
        return PromptImage.encode(section,name:name + " · 选区")
    }
}
