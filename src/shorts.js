// The TV, web and Music clients expose different signals. A short duration
// alone isn't evidence: plenty of ordinary videos and songs are very brief.
export function shortsLabel(text) {
  return /#(?:yt|youtube)?shorts?\b|\bshorts\b|\/shorts\//i.test(text || '')
}

export function isShort(node, title) {
  if (!node) return false
  if (/^(?:Shorts?|Reel)/i.test(node.type) || /(?:^|_)SHORTS?$/i.test(node.content_type || node.contentType) ||
      node.is_short || node.isShort || node.onSelectCommand?.reelWatchEndpoint ||
      /\/shorts\//i.test(node.url || node.webpage_url || '') || shortsLabel(title)) return true
  const endpoints = [node.endpoint, node.on_tap_endpoint, node.renderer_context?.command_context?.on_tap]
  if (endpoints.some(ep => ep?.name === 'reelWatchEndpoint' || ep?.metadata?.page_type === 'WEB_PAGE_TYPE_SHORTS' ||
      /\/shorts\//i.test(ep?.metadata?.url || ''))) return true
  const overlays = node.thumbnail_overlays || node.content_image?.overlays || node.header?.tileHeaderRenderer?.thumbnailOverlays || []
  return overlays.some(overlay => overlay.style === 'SHORTS' ||
    overlay.thumbnailOverlayTimeStatusRenderer?.style === 'SHORTS' ||
    overlay.badges?.some(badge => badge.icon_name === 'SHORTS' || badge.style === 'SHORTS'))
}
