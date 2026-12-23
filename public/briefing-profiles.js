// Fixed YouTube IDs prevent an outlet's description from following an
// impersonator or a recycled handle. This context never enters the model.
export const profiles = new Map([
  ['UC4V3oCikXeSqYQr0hBMARwg', {
    label: 'Attualità e commento',
    text: 'Alessandro Masala (Shy) e la redazione alternano rassegna, analisi e ironia. Masala ha discusso i limiti di una collocazione unica tra destra e sinistra, anche sui temi dell’immigrazione e della laicità.',
    links: [['Il progetto', 'https://www.breakingitaly.it/chi-siamo'], ['La risposta di Shy', 'https://www.youtube.com/watch?v=VDGwZk0LhtE']]
  }],
  ['UCsYN70T0gqR5U_xmWnZKcTQ', {
    label: 'Podcast e reportage',
    text: 'Chora Media pubblica rassegne, interviste e racconti di autori diversi. Per capire chi sostiene una tesi conta la firma della puntata e il ruolo di chi interviene.',
    links: [['Redazione', 'https://choramedia.com/chi-siamo/'], ['Programmi e autori', 'https://choramedia.com/']]
  }],
  ['UCRCWJCFoZUvkkWzIqzfBy6g', {
    label: 'Storia e geopolitica',
    text: 'Simone Guida e il gruppo di Nova Lectio producono documentari, reportage e approfondimenti. Leggono i conflitti e i mutamenti sociali attraverso le loro radici storiche.',
    links: [['La squadra', 'https://nova-lectio.com/chi-siamo/'], ['Canale', 'https://www.youtube.com/channel/UCRCWJCFoZUvkkWzIqzfBy6g']]
  }],
  ['UCAlNOYv6A-WMZ799N1iLMFA', {
    label: 'Economia e finanza',
    text: 'Progetto divulgativo di Il Punto Media. Racconta attualità, imprese e finanza dal punto di vista degli incentivi economici, dei costi e delle conseguenze per aziende e cittadini.',
    links: [['Il Punto Media', 'https://ilpuntomedia.com/media'], ['Autori', 'https://ilpunto.beehiiv.com/p/chi-sta-dietro-al-punto']]
  }],
  ['UCIgnGlGkVRhd4qNFcEwLL4A', {
    label: 'Tecnologia e prove pratiche',
    text: 'Rassegna in inglese dedicata a modelli, ricerca e strumenti di intelligenza artificiale. Privilegia le novità e le dimostrazioni d’uso. Per le prestazioni conta distinguere annunci, prove e confronti indipendenti.',
    links: [['Canale e video', 'https://www.youtube.com/channel/UCIgnGlGkVRhd4qNFcEwLL4A']]
  }],
  ['UC4UGTYAV8OSRmqBjYBPFn4w', {
    label: 'Commento politico',
    text: 'Giovanni Pizzigoni usa ironia e argomentazioni personali per discutere politica italiana ed estera. Sull’Ucraina, ad esempio, ha criticato le posizioni di parte della sinistra italiana.',
    links: [['Profilo MOIGE', 'https://www.moige.it/guida-un-anno-di-zapping/giopizzi/'], ['Intervento sull’Ucraina', 'https://www.youtube.com/watch?v=63yWet0LVL8']]
  }],
  ['UCwnKziETDbHJtx78nIkfYug', {
    label: 'Analisi strategica',
    text: 'Interpreta la politica internazionale attraverso la geografia, le vie commerciali e i rapporti di forza tra Stati. Le proiezioni sugli interessi dei governi sono ipotesi di analisi.',
    links: [['Canale', 'https://www.youtube.com/channel/UCwnKziETDbHJtx78nIkfYug'], ['Esempio sul Mar Nero', 'https://www.youtube.com/watch?v=QJZbS3hwGuU']]
  }],
  ['UChqUTb7kYRX8-EiaN3XFrSQ', {
    label: 'Agenzia internazionale',
    text: 'Agenzia di stampa di Thomson Reuters con una rete internazionale di cronisti. I suoi principi editoriali impegnano il gruppo a tutelare indipendenza e imparzialità. Una dichiarazione riportata va attribuita a chi la rilascia.',
    links: [['Trust Principles', 'https://www.thomsonreuters.com/en/about-us/trust-principles'], ['Reuters News', 'https://www.thomsonreuters.com/en/products-services/news-media']]
  }],
  ['UCNye-wNBqNL5ZzHSJj3l8Bg', {
    label: 'Rete internazionale · Qatar',
    text: 'Il canale in inglese di Al Jazeera privilegia reportage dal campo e voci poco rappresentate. La rete riceve fondi dal Qatar e dichiara autonomia editoriale. State Media Monitor segnala vincoli a livello di gruppo sui temi che toccano gli interessi di Doha.',
    links: [['Al Jazeera English', 'https://network.aljazeera.net/en/channels/aljazeera-english'], ['State Media Monitor', 'https://statemediamonitor.com/2026/06/al-jazeera-media-network-ajmn/']]
  }],
  ['UC7fWeaHhqgM4Ry-RMpM2YYw', {
    label: 'Emittente pubblica · Turchia',
    text: 'Canale internazionale in inglese della radiotelevisione pubblica turca TRT. Per la copertura della politica interna, State Media Monitor riporta rilievi della Commissione europea sul favore accordato da TRT ai partiti di governo.',
    links: [['TRT World', 'https://www.trtworld.com/article/13086696'], ['State Media Monitor', 'https://statemediamonitor.com/2026/10/turkish-radio-and-television-trt/']]
  }],
  ['UC16niRr50-MSBwiO3YDb3RA', {
    label: 'Servizio pubblico · Regno Unito',
    text: 'La BBC ha un mandato pubblico di accuratezza e imparzialità. La sua Carta le assegna anche il compito di raccontare il Regno Unito, la sua cultura e i suoi valori al pubblico internazionale.',
    links: [['Carta della BBC', 'https://www.gov.uk/government/publications/bbc-charter-and-framework-agreement/bbc-charter'], ['Criteri Ofcom', 'https://www.ofcom.org.uk/tv-radio-and-on-demand/broadcast-standards/section-five-due-impartiality-accuracy']]
  }]
])

export function profile(channel, node) {
  const entry = profiles.get(channel.id)
  if (!entry) return
  const details = node('details', 'brief-profile')
  const toggle = node('summary', '', entry.label)
  toggle.setAttribute('aria-label', 'Profilo di ' + channel.name + ' · ' + entry.label)
  details.append(toggle, node('p', '', entry.text))
  for (const [label, url] of entry.links) {
    const link = node('a', '', label + ' ↗')
    link.href = url
    link.rel = 'noopener noreferrer'
    link.target = '_blank'
    details.append(link)
  }
  return details
}
