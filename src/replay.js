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

// Only use chapters attached to YouTube's player bar. Description timestamps
// and the reading guide can refer to unrelated moments.
function playerChapters(markers) {
  if (!Array.isArray(markers)) return
  for (const key of ['DESCRIPTION_CHAPTERS', 'AUTO_CHAPTERS']) {
    const rows = markers.find(row => (row?.marker_key ?? row?.key) === key)?.value?.chapters
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > 1000) continue
    const chapters = []
    let previous = -1
    for (const row of rows) {
      const chapter = row?.chapterRenderer ?? row
      const millis = chapter?.time_range_start_millis ?? chapter?.timeRangeStartMillis
      const title = chapter?.title?.text ?? chapter?.title?.simpleText
      if (!Number.isSafeInteger(millis) || millis <= previous || (!chapters.length && millis !== 0) ||
          typeof title !== 'string' || !title.trim()) break
      chapters.push({ start: millis / 1000, title: title.trim() })
      previous = millis
    }
    if (chapters.length === rows.length) return chapters
  }
}

export function timelineDetails(info, data) {
  const replay = replaySegments(info?.heat_map, data)
  const overlay = data?.playerOverlays?.playerOverlayRenderer?.decoratedPlayerBarRenderer?.decoratedPlayerBarRenderer
  const chapters = playerChapters(info?.player_overlays?.decorated_player_bar?.player_bar?.markers_map ??
    overlay?.playerBar?.multiMarkersPlayerBarRenderer?.markersMap)
  return { ...(replay && { replay }), ...(chapters && { chapters }) }
}
