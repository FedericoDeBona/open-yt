// Only send the time range and relative replay intensity of each interval.
// The fallback /next response contains raw markers instead of SDK objects.
export function replaySegments(heatMap, data) {
  const mutations = data?.frameworkUpdates?.entityBatchUpdate?.mutations
  const raw = mutations?.find(row =>
    row.payload?.macroMarkersListEntity?.markersList?.markerType === 'MARKER_TYPE_HEATMAP'
  )?.payload.macroMarkersListEntity.markersList.markers
  const markers = heatMap?.heat_markers ?? raw
  if (!Array.isArray(markers) || markers.length < 2 || markers.length > 1000) return

  const segments = []
  let previous = -1
  for (const marker of markers) {
    const start = Number(marker?.time_range_start_millis ?? marker?.startMillis)
    const duration = Number(marker?.marker_duration_millis ?? marker?.durationMillis)
    const score = marker?.heat_marker_intensity_score_normalized ?? marker?.intensityScoreNormalized
    if (!Number.isSafeInteger(start) || start <= previous || !Number.isSafeInteger(duration) || duration <= 0 ||
        !Number.isFinite(score) || score < 0 || score > 1) return
    segments.push([start / 1000, (start + duration) / 1000, score])
    previous = start
  }
  if (segments.some(([, , score]) => score > 0)) return segments
}

export function replayDetails(heatMap, data) {
  const replay = replaySegments(heatMap, data)
  return replay ? { replay } : {}
}
