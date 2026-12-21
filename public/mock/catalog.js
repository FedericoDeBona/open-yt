// Fictional content. Playback and all library changes stay inside this preview.
export const videos = [
  ['live', 'Luci basse – Live in studio', 'Fuori Fase', 'Musica', '12:48', '128 mila', '2 giorni', 'Un set dal vivo in presa diretta. Si parte con chitarra e voce, poi entra la band per il finale.'],
  ['wave', 'Dentro l’onda gigante di Nazaré', 'Onda Lunga', 'Video', '18:32', '342 mila', '5 giorni', 'Come si forma un’onda gigante e perché il fondale di Nazaré attira i surfisti da tutto il mondo.'],
  ['space', 'Come si vive a 400 km dalla Terra?', 'Orbita', 'Video', '09:24', '1,2 Mln', '1 mese', 'Una giornata in orbita, dalla colazione alle passeggiate spaziali, con sedici albe in ventiquattr’ore.'],
  ['podcast', 'Le cose che non diciamo mai', 'A microfoni accesi', 'Podcast', '42:06', '64 mila', '1 giorno', 'Una conversazione sulle piccole paure di ogni giorno e su come imparare a riderci sopra.'],
  ['drive', 'La strada più bella delle Dolomiti', 'In Marcia', 'Video', '14:15', '92 mila', '3 giorni', 'Un’auto degli anni Ottanta, le curve dei passi dolomitici e una sosta in un’officina di montagna.'],
  ['vinyl', 'Anima analogica – Solo vinili', 'Lato B', 'Musica', '56:12', '213 mila', '2 settimane', 'Una selezione di soul e funk da vecchie stampe in vinile, registrata su nastro.'],
  ['rain', 'Tokyo di notte sotto la pioggia', 'Studio Kumo', 'Video', '32:30', '89 mila', '6 giorni', 'Una passeggiata senza commento tra i vicoli illuminati di Tokyo con i suoni della pioggia.'],
  ['peaks', 'Patagonia, la prima luce', 'Onda Lunga', 'Video', '23:17', '457 mila', '2 mesi', 'Una notte in tenda per vedere i primi raggi del sole sulle vette del Fitz Roy.'],
  ['jazz', 'Jazz Club', 'Blue Room', 'Musica', '28:04', '27 mila', '4 giorni', 'Una sessione jazz per sax, contrabbasso e batteria con tre improvvisazioni registrate dal vivo.'],
  ['tokyo', 'Tokyo, ore 18:42', 'Studio Kumo', 'Animazione', '14:02', '784 mila', '2 settimane', 'Una ragazza aspetta l’ultimo treno. Tra le frequenze della radio sente un messaggio destinato a lei.']
].map(([id, title, author, type, duration, views, age, summary]) => {
  const [minutes, seconds] = duration.split(':').map(Number)
  return { id, title, author, type, duration, views, age, summary, length: minutes * 60 + seconds }
})
export const byId = Object.fromEntries(videos.map(item => [item.id, item]))
