const speaker = 'M3 9h4l5-4v14l-5-4H3Z'
const paths = {
  volumeHigh: speaker + 'M15.5 9a4 4 0 0 1 0 6M18 5.5a8.5 8.5 0 0 1 0 13',
  volumeLow: speaker + 'M15.5 9a4 4 0 0 1 0 6',
  volumeOff: speaker + 'M16 9.5l5 5m0-5-5 5',
  bolt: 'M13.6 2 4.5 13h6.6l-.8 9L20 10.5h-7.2L13.6 2Z',
  loading: 'M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20',
  dismiss: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M5.64 5.64l12.72 12.72',
  menu: "M3 5h18M3 12h18M3 19h18",
  minimize: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM12 11h7v5h-7z",
  maximize: "M4 18 18 4M8 4h10v10M4 12v8h8",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M3 5h4v4H3zM3 15h4v4H3zM11 5h10M11 9h6M11 15h10M11 19h6",
  more: "M5 11a1 1 0 1 0 .01 0M12 11a1 1 0 1 0 .01 0M19 11a1 1 0 1 0 .01 0",
  devices: 'M12 17H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2M8 17l-1 3m-2 0h6M16.5 9h4a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 16.5 9M18 18.5h1',
  history: 'M3 4v5h5M3 9a9.3 9.3 0 1 1 .6 8M12 7v5l3 2',
  like: 'M6.5 10H3v11h3.5M6.5 10l4-5.3L11.6 2c1.9 0 3 1.4 2.5 3.5l-.8 3.3h6.2c1.6 0 2.3 1.3 1.9 2.9l-2 7.3c-.3 1.2-1.2 2-2.6 2H6.5z',
  share: 'M14 4l8 7-8 7v-4c-5.1 0-8.8 1.9-12 6 1-7.5 5.3-11.4 12-12z',
  pip: 'M9 18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v2M6 8l4 4m0-3.5V12H6.5M14 11h7q1 0 1 1v6q0 1-1 1h-7q-1 0-1-1v-6q0-1 1-1Z',
  fullscreen: 'M9 4H4v5M15 4h5v5M4 15v5h5m6 0h5v-5',
  shrink: 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
  link: 'M10 13.8a5 5 0 0 0 7.5.6l3-3a5 5 0 0 0-7.1-7.1l-1.6 1.6M14 10.2a5 5 0 0 0-7.5-.6l-3 3a5 5 0 0 0 7.1 7.1l1.6-1.6',
  spark: 'M10 3c1.2 6.7 2.8 8.6 9 10-6.2 1.4-7.8 3.3-9 10-1.2-6.7-2.8-8.6-9-10 6.2-1.4 7.8-3.3 9-10ZM19 1v6m-3-3h6',
  subscriptions: 'M7 3h10M4 6h16M4 9h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm6 4v4l4-2z',
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.3v-6a1 1 0 0 0-1-1h-3.4a1 1 0 0 0-1 1v6H4a1 1 0 0 1-1-1z',
  music: 'M9 17V5l12-2v12M9 9l12-2M9 17.5a3 2.6 0 1 1-6 0 3 2.6 0 1 1 6 0M21 15.5a3 2.6 0 1 1-6 0 3 2.6 0 1 1 6 0',
  user: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M15 9.4a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5.2 18.4c1.9-5.1 11.7-5.1 13.6 0',
  queue: 'M3 5h17M3 11h10M3 17h8M16 13v8l6-4z',
  views: 'M1.5 12S5 5 12 5s10.5 7 10.5 7S19 19 12 19 1.5 12 1.5 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0m-2 5.5 5 5',
  video: 'M5 5h8q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3zm11 5 6-4v12l-6-4z',
  audio: 'M3 15v-3a9 9 0 1 1 18 0v3M3 15q0-2 2-2h1q2 0 2 2v4q0 2-2 2H5q-2 0-2-2zM16 15q0-2 2-2h1q2 0 2 2v4q0 2-2 2h-1q-2 0-2-2z',
  play: 'M5 4Q5 1 8 2.5l13 8q2.5 1.5 0 3l-13 8Q5 23 5 20Z',
  pause: 'M5 3h5v18H5zM14 3h5v18h-5z',
  next: 'M3 5v14l12-7zM18 5h1.7v14H18z',
  previous: 'M21 5v14L9 12zM6 5H4.3v14H6z',
  right: 'm9 5 7 7-7 7',
  back: 'm15 5-7 7 7 7',
  down: 'm5 9 7 7 7-7',
  first: 'M5 4h14M12 21V9m-6 6 6-6 6 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  save: 'M5 5q0-2 2-2h10q2 0 2 2v16l-7-4-7 4z',
  add: 'M3 5h14M3 11h10M3 17h8M18 13v8M14 17h8',
  close: 'm6 6 12 12M18 6 6 18',
  refresh: 'M21 11a9 9 0 1 0-2 7M21 4v7h-7',
  shuffle: 'M3 6h2c6 0 8 12 14 12h2m-3-3 3 3-3 3M3 18h2q2 0 4-3m6-7q2-2 4-2h2m-3-3 3 3-3 3',
  all: 'M3 11V9q0-4 4-4h13m-3-3 3 3-3 3M21 13v2q0 4-4 4H4m3-3-3 3 3 3',
  one: 'M3 11V9q0-4 4-4h13m-3-3 3 3-3 3M21 13v2q0 4-4 4H4m3-3-3 3 3 3M10.5 10 13 9v6',
  speed: 'M3.3 18a10 10 0 1 1 17.4 0M12 14l5-6M6 13h1m5-6V6M7.5 9.5l-.7-.7M17 13h1M13 14a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  settings: 'm10 2-.8 2.3-2.6 1.4-2.3-.2-2 3.4 1.6 2v2.4l-1.6 2 2 3.4 2.3-.2 2.6 1.4.8 2.1h4l.8-2.2 2.6-1.4 2.3.2 2-3.4-1.6-2v-2.4l1.6-2-2-3.4-2.3.2-2.6-1.4L14 2zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
}

export function glyph(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'glyph ' + name)
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}
