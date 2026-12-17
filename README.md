# NanniTube

Webapp privata per telefono e desktop con riproduzione video, modalità Solo audio, coda e libreria YouTube. Il server apre gli stream YouTube con l'account Google collegato quando disponibile, usa yt-dlp come alternativa e inoltra gli intervalli HTTP richiesti dal player.

## Desktop e passaggio tra dispositivi

La vista desktop si attiva da 1000 pixel di larghezza, oppure da 800 con un puntatore preciso come il mouse. Puoi comprimere il menu laterale e scegliere la griglia o l’elenco. Il browser ricorda entrambe le preferenze. I filtri della Home agiscono sui contenuti già caricati. I commenti sono già aperti sotto il video. Coda e suggerimenti restano a destra.

Usa **Indietro** nel browser o il gesto sul trackpad del Mac per tornare alla vista precedente. Se hai aperto un video dalla Home, torni alla Home con il mini-player. Se dal video hai aperto un canale, torni al video in grande.

Sul desktop, passa il mouse sull’altoparlante accanto a “Successivo” per regolare il volume. Le frecce ↑ e ↓ lo regolano a passi del 5%. Fai clic sull’altoparlante o premi `M` per disattivare e riattivare l’audio. Il browser ricorda volume e muto solo in locale. Sul telefono il volume resta quello del dispositivo, anche quando usi “Passa qui”.

Con `Spazio` o `K` metti in pausa o riprendi. Usa ← e → oppure `J` e `L` per saltare indietro e avanti di 10 secondi. Premi `I` per passare al mini-player e tornare al lettore. Le scorciatoie funzionano anche fuori dal lettore, tranne quando scrivi, scegli una voce da un menu a tendina o usi una finestra di dialogo. Premi `/` per cercare e usa le frecce e Invio per scegliere un suggerimento.

Premi `T` o scegli **Modalità cinema** accanto a **Schermo intero** per centrare il video nella finestra con due bande nere sopra e sotto. Scorri verso il basso per leggere i commenti. Premi `T` o `Esc` per tornare alla vista normale. Con `F` attivi o disattivi lo schermo intero.

Se ricarichi la scheda con un video aperto, il lettore torna alla stessa vista e allo stesso punto. Se avevi messo in pausa, resta in pausa. A schermo intero il video riempie subito la finestra. Se il browser richiede un gesto per ripartire, scegli **Riprendi** o premi `Spazio`. Se il video è già in riproduzione e vedi ancora le barre del browser, premi `F`.

Apri NanniTube con lo stesso account sul secondo dispositivo e scegli **Passa qui**. Il lettore riprende dalla posizione condivisa, anche in Music. Su desktop riparte sempre in video, anche se sul telefono ascoltavi solo l’audio. Trasferisce la playlist e gli elementi già caricati in coda (fino a 100), la cronologia della coda, l’ordine casuale, la ripetizione e la riproduzione automatica.

L’account ha una sola riproduzione attiva. Quando il nuovo lettore parte, anche se scegli un altro video, il precedente si ferma. Se il primo dispositivo è offline o il sistema ha sospeso la webapp, riceverà il comando alla riconnessione. Puoi mettere in pausa per riprendere più tardi. La × del mini-player attivo chiude la sessione condivisa e svuota la coda.

Il server aggiorna la posizione ogni quattro secondi circa durante l’ascolto e alla pausa. Salva l’ultima sessione in `playback.json` nella directory dati. Ogni dispositivo apre il proprio stream usando la sua sessione di accesso.

## Usare il lettore

- Su desktop tutti i contenuti partono in video, anche in **Music**. Sul telefono **Home** avvia i contenuti in video e **Music** in solo audio. Il pulsante in alto a destra permette di passare da **Audio** a **Video** e viceversa.
- Durante la riproduzione, se il video è visibile nella pagina o a schermo intero, NanniTube chiede al dispositivo di mantenere acceso lo schermo. In pausa, in background, nel mini-player e in modalità audio tornano a valere le impostazioni del dispositivo.
- Per trovare i **punti più rivisti**, passa il mouse sulla barra o trascina il cursore. Se YouTube fornisce i dati per il video, sopra la barra compare una curva. I picchi più alti indicano le parti riviste più spesso.
- Nel lettore aperto la barra rossa indica la posizione corrente. Il grigio chiaro mostra i tratti già caricati dal browser e il grigio scuro quelli ancora da caricare. Quando il video è visibile, contano solo gli intervalli in cui audio e immagini sono entrambi disponibili. Durante il caricamento compare un indicatore circolare al posto dell’icona Play/Pausa, anche nel mini-player. Il motivo dell’attesa resta disponibile per i lettori di schermo.
- Su desktop, fai clic sul video aperto per mettere in pausa o riprendere. Con un doppio clic entri o esci dallo schermo intero. Sul telefono, tocca il video o la copertina per mostrare o nascondere i comandi e usa il tasto Play/Pausa per mettere in pausa o riprendere. Quando riprendi il video, i comandi iniziano a scomparire dopo mezzo secondo. Se li richiami, restano visibili per tre secondi.
- Tocca due volte a destra del video per avanzare di 5 secondi o a sinistra per tornare indietro di 5 secondi. Finché vedi il totale sul video, ogni altro tocco sullo stesso lato aggiunge 5 secondi al salto.
- Dall’ingranaggio puoi scegliere la velocità e, in modalità video, la risoluzione. Su desktop trovi l’ingranaggio nella barra in basso. Ogni nuovo contenuto parte a 1× con la qualità automatica. Le impostazioni restano attive durante la pausa e passando da video ad audio e viceversa.
- Trascina il cursore rosso per scegliere un punto e rilascialo per confermare.
- Sui dispositivi compatibili, tocca **Picture in Picture** a sinistra di **Schermo intero** per aprire il video nella finestra flottante del sistema. Puoi cambiare app o ridurre il lettore. Tocca di nuovo il pulsante per tornare alla visione nella pagina.
- Su desktop puoi aprire **Picture in Picture** anche dal mini-player, con il pulsante accanto alla X. Per ridimensionare la finestra PiP trascina un angolo esterno. Il browser e il sistema operativo stabiliscono le dimensioni minime e massime.
- Se il PiP dell’app aggiunta al Dock da Safari non si ridimensiona, tieni premuto **⌥ Opzione** mentre fai clic sul pulsante PiP e scegli **Apri in Safari**. La stessa opzione compare se l’app installata su iPhone, iPad o Mac non riesce ad aprire il PiP. Il video si apre in pausa alla stessa posizione. Premi Play, poi **Picture in Picture**. Se Safari non si apre, usa **Copia link con posizione** e incollalo in Safari.
- Con un video aperto in grande ruota il telefono in orizzontale per allargare il lettore. Riportalo in verticale per tornare alla vista normale. Home, canali, mini-player e modalità audio mantengono l’interfaccia verticale. Se il browser non permette di bloccare l’orientamento, le barre di sistema possono comunque ruotare.
- **Schermo intero** mantiene i comandi di NanniTube. Su iPhone disattiva il blocco orientamento nel Centro di Controllo e gira il telefono. Se iOS non consente lo schermo intero per il lettore, il video occupa tutta la finestra disponibile. Le barre di sistema restano sotto il controllo di iOS.
- **Video** sceglie la risoluzione più alta disponibile tra i formati compatibili con il browser. A parità di risoluzione dà priorità alla frequenza dei fotogrammi e poi al bitrate. Se il formato non parte, il lettore riprova con formati più compatibili che possono avere una risoluzione inferiore.
- Sul telefono **Audio** scarica solo la traccia sonora, anche durante i tentativi automatici. Passando da Video ad Audio, NanniTube rilascia il flusso video.
- Quando metti l’app in background senza Picture in Picture, NanniTube mette in pausa le immagini e conserva il flusso video. Al ritorno riallinea l’immagine all’audio. Se il punto raggiunto non è più in memoria, il browser può dover caricare nuovi dati.
- Su iPhone, iPad e Safari per Mac, anche nell’app installata, il lettore prova prima HLS per entrambe le tracce per riprendere direttamente dal punto salvato. Sceglie la risoluzione più alta disponibile in H.264. Su Safari per Mac puoi passare da **Auto** a **Massima** nel menu **Qualità** per provare le risoluzioni superiori, quando disponibili, mantenendo lo stesso flusso audio. Se l’audio parte e dopo circa quattro secondi manca ancora l’immagine, prova automaticamente un flusso diretto. Per un blocco a riproduzione avviata attende circa otto secondi. Se manca solo l'immagine, l'audio continua e il video si riallinea appena torna disponibile. Dopo tre tentativi compare **Riprova**. Se torna la connessione, il lettore riprova anche da solo.
- All’avvio della riproduzione e quando l’app passa in background, il lettore richiede **Precedente** e **Successivo** sulla schermata di blocco. Puoi cambiare posizione con la barra temporale. I controlli effettivamente visibili dipendono dal sistema.
- Su iPhone, senza Picture in Picture, in background rimane attivo solo l’audio. Se iOS segnala un’interruzione, il lettore aspetta che finisca e prova a riprendere dallo stesso punto. Se iOS blocca il tentativo in background, il lettore riprova al ritorno nell’app. Un comando di pausa dal lettore o dalla schermata di blocco annulla la ripresa automatica.
- Sotto il titolo e il canale trovi le prime tre righe della descrizione. Se il testo è più lungo, tocca **Mostra altro** per leggerlo tutto e vedere i conteggi esatti. Tocca **Mostra meno** per tornare all’anteprima. Tocca il nome o l’immagine del canale per aprirlo nel catalogo.
- **Mi piace** registra il video nella raccolta **Video piaciuti** di YouTube. Il pollice in su si riempie dopo la conferma. Il conteggio pubblico è quello restituito da YouTube. L’icona di condivisione apre il menu del telefono o copia il link. Tocca il segnalibro per scegliere una playlist o **Guarda più tardi**.
- Sul telefono tocca l’anteprima **Commenti** per leggere gli altri commenti, ordinarli per popolarità o data e caricarne altri. Tocca un riferimento come **1:23** per saltare a quel punto. I suggerimenti sotto l’anteprima rimangono disponibili anche con la riproduzione automatica disattivata.
- **Account** mostra cronologia e playlist. Apri l'ingranaggio per rinnovare il consenso a YouTube o uscire da questo browser. La lente cerca titoli e accetta link YouTube.
- Su telefono, trascina dal bordo sinistro verso destra per tornare alla pagina precedente da un canale, una playlist, la ricerca o la cronologia. Puoi vedere in anteprima la pagina di provenienza e annullare il gesto tornando indietro con il dito.
- Nei canali ogni video occupa una riga, con la miniatura a sinistra. Scorri sui video per cambiare scheda oppure trascina la barra delle schede per trovare quella che cerchi. Ogni scheda ricorda la posizione di lettura.
- Tieni premuto un video consigliato per scegliere **Non mi interessa**, se disponibile. La scheda viene rimossa solo quando YouTube conferma la richiesta. NanniTube non conserva una lista locale di esclusioni.
- Per passare da Home a Music o Account, tocca una scheda oppure trascina il dito lungo la barra inferiore e rilascialo sulla scheda che vuoi aprire. Per annullare, torna alla scheda di partenza o sposta il dito sopra la barra prima di rilasciarlo.
- Ogni scheda conserva la pagina aperta, i risultati caricati e la posizione di scorrimento. Tocca di nuovo la scheda attiva per tornare alla schermata principale o risalire in cima. La ricerca mostra le ultime sei ricerche finché la pagina rimane aperta. Tocca la × accanto a una voce per eliminarla.
- Riduci il lettore con la freccia in alto oppure trascina verso il basso dal video, dalla copertina, dal titolo o dai comandi. Sul telefono il video si riduce gradualmente seguendo il dito. Con un gesto deciso o dopo circa un terzo del percorso si aggancia in basso a destra al rilascio, con la coda richiusa. Riporta il dito al punto di partenza per annullare. La freccia in alto richiama invece l’angolo scelto manualmente. Nei commenti, su telefono in verticale, puoi continuare a controllare il video in alto. Nel mini-player la linea rossa indica solo l’avanzamento. Per spostarti nel video, tocca l’immagine fuori dai comandi e usa la barra del lettore aperto. Il pulsante centrale mette in pausa o riprende la riproduzione. La X interrompe la riproduzione e svuota la coda.
- Trascina il video del mini-player o la barra del titolo e rilascia per agganciarlo all’angolo più vicino. Con la tastiera puoi usare Alt e le frecce quando il mini-player ha il focus. Il browser ricorda l’angolo scelto.
- Tocca un video o un brano per riprodurlo al posto di quello corrente. Anche in Music e nelle playlist, il singolo tocco lascia la coda invariata. Con **+** aggiungi solo il contenuto scelto. Se la coda è vuota, il video già in riproduzione continua e resta fuori dalla coda. Se il lettore è fermo, in pausa o a fine riproduzione, il contenuto aggiunto parte subito nel mini-player.
- Per avviare una raccolta, premi **Riproduci in ordine** o le frecce incrociate per l’ordine casuale. Entrambi i comandi sostituiscono la coda con i primi 100 elementi caricati al massimo. Scorri verso il fondo per caricare altri risultati prima di avviare.
- In **Coda**, **Riproduzione automatica** è attiva per impostazione predefinita. Al termine dell’ultimo elemento, il lettore prova ad avviare un contenuto simile suggerito da YouTube. Gli elementi aggiunti manualmente e la ripetizione hanno la precedenza. La scelta resta salvata sul dispositivo.
- Per i video, NanniTube riordina i **Suggeriti** di YouTube sul dispositivo. Confronta parole e nomi nei titoli, canale e formato con il video in corso e con quello da cui è partito l’autoplay. Se scegli un altro video, la sequenza riparte da lì. L’autoplay salta i video riprodotti di recente nella sessione. A parità di pertinenza vale l’ordine di YouTube. La Home conserva il suo ordine.
- Nel lettore audio e nella coda le frecce incrociate mescolano i contenuti in attesa. Disattivandole si ripristina l'ordine originale. Il tasto di ripetizione passa da spento a ripeti coda, ripeti singolo e di nuovo spento.
- Quando la coda è vuota, trovi Autoplay e ripetizione nelle impostazioni del video. Dal primo elemento aggiunto, premi il titolo nel mini-player per aprire o richiudere la coda. La coda segue il video mentre lo sposti. Con il lettore aperto la trovi sopra i suggerimenti, a destra su desktop e sotto i dettagli sul telefono. La riga evidenziata indica il contenuto in riproduzione. Tocca una riga precedente per tornare indietro.
- In **Coda**, premi **Salva** e scegli la playlist di destinazione per aggiungere una volta ogni video dell’elenco, inclusi quelli già riprodotti. Lascia aperta la finestra fino alla fine del salvataggio.
- Nella coda, tocca la freccia verso l'alto per scegliere cosa riprodurre subito dopo. Per rimuovere un brano, scorri sulla riga verso destra o sinistra e rilascia quando **Rimuovi** diventa rosso. **Annulla** ripristina l'ordine dopo uno spostamento, una rimozione o lo svuotamento della coda. Quando la coda si svuota, **Annulla** compare per sei secondi. Negli altri casi resta disponibile fino alla modifica successiva, al cambio di brano o alla chiusura della coda.
- Le miniature mostrano una barra rossa per la parte già vista. Nella Home e nei risultati di ricerca, tocca il nome sulla copertina per aprire il canale. Sotto il titolo trovi le visualizzazioni e la data di pubblicazione, quando disponibili. Tocca un video per riprendere da dove ti eri fermato. I video finiti ricominciano da zero.
- Quando scegli di nuovo un brano, parte da 0:00. Vale per i contenuti aperti da Music e per quelli che YouTube identifica come musica anche nelle altre viste. Pausa, mini-player e **Passa qui** mantengono il punto di ascolto.
- NanniTube conserva nel browser fino a 200 posizioni per account collegato. Se YouTube fornisce solo la percentuale vista, l'app stima il punto di ripresa dalla durata.
- Con YouTube collegato, l'app invia la posizione durante la riproduzione, alla pausa e al cambio di video dopo almeno quattro secondi di visione. Il lettore mostra un avviso se YouTube non conferma l’invio. L'aggiornamento nell'app ufficiale dipende da YouTube.

All'apertura, l'app carica in parallelo i suggerimenti di Home, Music e Iscrizioni, poi le anteprime di Account. Prepara anche le prime copertine senza avviare gli stream. Il server riutilizza le prime pagine dello stesso account per due minuti e il browser le mostra subito anche dopo la scadenza. Dopo quattro minuti per i feed e 90 secondi per le anteprime di Account, il ritorno alla scheda avvia un aggiornamento in sottofondo. I nuovi suggerimenti compaiono alla visita successiva se sei in cima e non hai caricato altre pagine. Trascina verso il basso per richiedere nuovi suggerimenti subito.

Tieni premuto un video o una playlist e scegli **Aggiungi a Rapidi**. Sul computer puoi anche usare il tasto destro. I **Rapidi** compaiono in cima a **Per te** in una fila di copertine quadrate. Scorri di lato per vederli tutti.

- In basso sulle copertine delle playlist, tocca **Play** per partire in ordine o le **frecce incrociate** per mescolare i primi 100 contenuti disponibili. Tocca il centro della copertina per aprire la playlist.
- Per cambiare l’ordine, tieni premuta una copertina finché si solleva, trascinala a destra o sinistra e rilasciala. Avvicinala al bordo per scorrere lungo la fila. Con la tastiera seleziona la copertina con Tab e usa Alt insieme alla freccia sinistra o destra.
- Per aprire il menu, tieni premuta la copertina e rilasciala senza spostarla. Scegli **Rimuovi da Rapidi** per toglierla. Quando la fila è vuota, scompare.
- NanniTube condivide i Rapidi e il loro ordine tra i dispositivi dello stesso account. Al primo accesso da ciascun browser unisce i vecchi Rapidi a quelli già presenti, senza duplicati. I Rapidi restano separati dalla libreria e dalle playlist di YouTube.

In **Home** scegli **Per te** per i video, i mix e le playlist consigliati da YouTube oppure **Iscrizioni** per i video dei canali che segui. Le due viste ricordano separatamente lo scorrimento. Tocca la copertina per avviare il video. L’icona e il testo sotto la copertina aprono il canale. Scorri a destra o sinistra sul canale per passare tra Home, Video, Live, Podcast, Uscite, Playlist e Post quando disponibili. L’app nasconde gli Short riconosciuti dai dati di YouTube. Se manca l’etichetta, nelle playlist, nella cronologia e nella ricerca con account Google filtra anche i video verticali fino a tre minuti quando sono disponibili le dimensioni. Per riprodurre un mix o una playlist in ordine o in modalità casuale, apri prima la raccolta. Con il collegamento tramite Google, NanniTube segue la riga **Consigliati** di YouTube TV e le sue pagine successive, mantenendo video e mix nell’ordine restituito. Le raccomandazioni possono differire da YouTube sul telefono.

In **Cerca** le parole digitate vengono inviate a YouTube per i suggerimenti. Tocca una proposta per cercarla oppure la freccia per completare il testo. Con **Tutti** vedi sia video sia playlist. Usa **Video** o **Playlist** per limitare la ricerca. Quando ti avvicini al fondo di un elenco, le pagine successive si caricano automaticamente.

**Music** si apre con **Da ascoltare ora**, fino a sei mix, radio e playlist. Tocca la copertina o ▶ per avviare subito la raccolta in ordine. Il titolo apre la lista dei brani. La selezione alterna mix personali, radio degli artisti che ascolti, playlist e generi.

Due posti sono riservati alla scoperta. **Nuovi per te** privilegia i brani con meno visualizzazioni e gli artisti suggeriti da più radio legate ai tuoi ascolti. **Esplora** cerca artisti meno ricorrenti nelle stesse radio o in due radio affini che li consigliano entrambe. Ogni artista compare una sola volta tra le due selezioni. L’app esclude anche gli artisti riconosciuti nella cronologia disponibile, nei 50 video più recenti a cui hai dato Mi piace, nei riascolti e nelle radio abituali. Se mancano candidati adatti, restano disponibili i mix abituali.

**Novità** mostra solo uscite degli ultimi 90 giorni di artisti che ascolti o che compaiono nelle tue radio. Ogni copertina riporta la data indicata dal distributore. Tocca il singolo o l’album per riprodurlo subito dal primo brano. Quando mancano date verificabili, la sezione può avere meno proposte o restare vuota.

**Playlist della community** confronta i brani delle playlist pubbliche degli utenti con gli artisti dei tuoi ascolti e delle tue radio. Sotto il nome del curatore vedi alcuni artisti in comune. Tocca la copertina per avviare la playlist o il titolo per sfogliarla.

Le radio partono da brani riconosciuti come musica e ascoltati per almeno metà o per 90 secondi. Se gli ascolti non bastano, l’app cerca altri brani di partenza tra i riascolti di YouTube Music. L’autoplay segue la stessa radio, salta i doppioni riconoscibili e al termine cerca una nuova radio dall’ultimo brano. Se YouTube non offre altre proposte musicali, la riproduzione si ferma.

Per escludere i video già visti, NanniTube consulta fino a 20 pagine della cronologia di YouTube. Conserva fino a 500 voci in memoria per 15 minuti per l’account collegato e rilegge la pagina più recente quando aggiorni il feed. Oltre agli identificativi confronta artista e titolo per riconoscere lo stesso brano in versione audio e video. Gli ascolti più vecchi o assenti dalla cronologia possono sfuggire al filtro. Il dispositivo ricorda per account gli ultimi 1.000 brani riprodotti in Music, fino a 500 nomi di artisti e le ultime 39 proposte per dare precedenza a contenuti diversi quando aggiorni o riapri l’app. Apri una raccolta per vederne il contenuto e riprodurla.

I suggerimenti dipendono da ciò che YouTube restituisce per il profilo e possono variare tra app e dispositivi. L'app usa le sezioni della versione TV di YouTube per i consigli e la cronologia. Il browser conserva la coda, le opzioni casuale e ripetizione e le posizioni di riproduzione.

## Punti chiave, chat e verifica

Quando apri un video nel lettore, **In breve** parte automaticamente se il video ha sottotitoli leggibili e YouTube lo identifica come non musicale. I pulsanti **In breve** e **Chiedi** restano nascosti durante il controllo, per la musica, per i video senza categoria e quando la trascrizione non è utilizzabile. Se chiudi il pannello di un video compatibile, i pulsanti restano disponibili per riaprirlo.

Accanto al livello di clickbait, tocca **Perché?** per leggere il motivo e **Nascondi** per richiuderlo. Seguono un breve sunto del video e i temi, uno alla volta. Apri un tema per leggere i dettagli, gli esempi o le obiezioni e saltare al punto che ti interessa. Aprendo un altro tema si chiude il precedente. Riaprire il pannello durante la generazione recupera i risultati già disponibili.

Alla fine dell’analisi **Verifica argomento** compare solo nei temi con almeno un’affermazione da controllare. Una linea verticale unisce gli orari consecutivi dello stesso tema. Quando la linea si interrompe, nel video si passa ad altri argomenti prima di tornare al tema. Il tema corrente si evidenzia senza aprirsi automaticamente. Sul desktop il pannello è nella colonna a destra, sul telefono prima dei commenti.

Il server invia titolo, metadati e trascrizione al modello selezionato per generare la guida in un’unica fase. Accetta soltanto orari presenti nella traccia. Se la prima traccia termina con oltre 45 secondi di anticipo, prova le altre lingue. Se il divario rimane o manca il titolo, il livello di clickbait risulta non valutabile.

Per riconoscere chi parla, **In breve** e **Chiedi** confrontano titolo e nome del canale con il parlato. Il modello usa il nome o lo pseudonimo quando il contesto lo conferma. Se il canale pubblica un’intervista o ripropone un filmato, chi parla può essere una persona diversa da chi ha pubblicato il video.

**Chiedi** risponde in italiano usando i sottotitoli, la posizione del lettore e fino a sei scambi precedenti. Per ogni domanda l’IA decide se basta il video o se cercare sul web, ad esempio per verificare una dichiarazione o trovare dati aggiornati. Puoi anche chiedere di usare solo il video.

Durante la ricerca compare «Ricerca sul web…». Il server invia ai servizi di ricerca le parole chiave preparate dal modello. Sotto la risposta trovi i link alle fonti web citate e puoi toccare gli orari per riascoltare i passaggi del video. Se mancano riscontri sufficienti, la chat lo segnala. La conversazione resta in memoria nella pagina fino al cambio del video o alla chiusura del lettore.

Durante la stessa lettura di **In breve**, il modello classifica le affermazioni e prepara le parole chiave per un massimo di tre fatti per tema. Opinioni, raccomandazioni, previsioni e ipotesi possono comparire nel riassunto. Il server ammette alla verifica solo affermazioni classificate come fatti osservabili o norme esistenti. Se non ne rimangono, il tema resta senza pulsante di verifica. Il server conserva questi dati in memoria e invia le affermazioni alla pagina solo quando avvii la verifica. Se nel frattempo la guida scade o cambia il modello, puoi aggiornare i punti chiave per ripetere la verifica.

Apri un tema e tocca **Verifica argomento** per avviare le ricerche sul web. Mentre il server cerca le fonti, vedi subito le affermazioni in ordine cronologico. Tocca l’orario di ciascuna per riascoltarla. I risultati compaiono sotto le rispettive frasi. Se il modello scarta una frase dopo averne esaminato il contesto, la trovi indicata come «Esclusa dalla verifica». Il modello riceve i fatti da controllare, il parlato originale di tutti i passaggi del tema, la data di pubblicazione e il resto della trascrizione per interpretare citazioni, repliche e correzioni. Il sunto e le etichette della guida restano fuori dalla verifica.

Il server cerca pagine di istituzioni, università e testate selezionate usando DuckDuckGo, i riferimenti esterni di Wikipedia e i feed ANSA. Legge i passaggi pertinenti direttamente dalle pagine raggiungibili. Interroga OpenAlex e Crossref per gli abstract e, secondo l’argomento, anche PubMed, Banca Mondiale, data.europa.eu, ISTAT, il portale del Governo italiano e NASA. Per il PNRR e il debito comune può consultare anche un elenco di documenti della Camera, della Commissione europea e dell’Eliseo. Legge il contenuto online al momento della verifica.

Per la pressione fiscale e l’occupazione in Italia il server cerca anche le tavole allegate ai comunicati ISTAT. Mostra le percentuali annuali e calcola le variazioni degli occupati rispetto allo stesso mese degli anni precedenti, arrotondate a un decimale in milioni. Il link «Elaborazione NanniTube» apre la pagina da cui scaricare i dati. Per il recupero dell’evasione consulta anche la Camera e l’Agenzia delle entrate-Riscossione. Se manca la data di pubblicazione nei metadati di riproduzione, prova a recuperarla tramite YouTube Data API.

Il modello seleziona i passaggi tramite codici distinti dagli orari del video. NanniTube mostra il testo della fonte o i dati elaborati dalle tavole. Se la spiegazione ripete una cifra contestata o confonde un dato con la sua causa, il server può chiedere una precisazione sulle stesse prove. Il server scarta gli orari esterni al passaggio e le cifre assenti dal parlato selezionato. Il modello associa i verdetti alle affermazioni originali tramite il loro numero. Quando ci sono prove, il server chiede allo stesso modello di ricontrollare conclusione e spiegazione. Se le prove sono insufficienti, può comunque mostrare un passaggio sullo stesso tema per il controllo manuale. I risultati dipendono dalle fonti accessibili e possono contenere errori. Apri i link per controllare i documenti originali.

**Chiedi** e **Verifica argomento** si attivano solo su richiesta. Tutte le funzioni usano i sottotitoli YouTube, anche automatici. Il server privilegia l’italiano e conserva solo in memoria fino a 16 trascrizioni e riassunti per un’ora. I sottotitoli possono contenere errori e non descrivono necessariamente quello che appare a schermo.

### News

In Esplora, dopo Music, trovi le News. Su telefono e tablet la voce è disponibile anche nella barra inferiore. La rotella in News e **Impostazioni News** nell’account permettono di scrivere gli interessi in linguaggio naturale, indicare temi da escludere e indicare più città o regioni separate da virgole. Questi campi partono vuoti. Le fonti internazionali sono inizialmente attive.

**Per te** propone fino a dieci storie. La selezione bilancia automaticamente interessi, notizie principali e scoperte. Le esclusioni hanno la precedenza sugli interessi e sugli argomenti seguiti. Quando una sezione ha pochi risultati, le altre completano la rassegna. **Principali** ordina per importanza generale. **Tutte**, le categorie, **Locali** e gli argomenti ricorrenti consentono di esplorare il resto dell’edizione. Dal menu **…** puoi chiedere più o meno notizie simili, seguire o nascondere il tema indicato. Puoi annullare queste scelte in **Argomenti e preferenze**. I segnalibri delle News restano sul dispositivo.

La ricerca usa YouTube News Italia e, se abilitato, il feed statunitense, ricerche pubbliche di video recenti, feed giornalistici e ufficiali e ricerca web limitata a editori ammessi. La selezione è indipendente dalle iscrizioni. Il motore AI riceve preferenze, titoli e testi e propone le parole chiave da cercare. Le ricerche esterne possono includere la località. Il servizio conserva l’ultima edizione e le preferenze in `news.json` nella directory privata dei dati.

Per ogni edizione il modello seleziona fino a 16 eventi. Confronta titoli, descrizioni, passaggi dei sottotitoli di massimo due video per gruppo e testi degli editori. Una notizia solo testuale richiede almeno una citazione ritrovata in una pagina o nel feed dell’editore. Il server ricontrolla fino a tre notizie senza video per aggiornamento nelle prime 48 ore. **Cosa è cambiato** evidenzia gli sviluppi individuati o l’arrivo di un video. La selezione, i raggruppamenti e le sintesi automatiche possono contenere errori. La presenza di una citazione non garantisce la correttezza dell’intero resoconto.

Premi **Play** sulla copertina statica per aprire il mini player dal punto suggerito dal testo. Il minuto è indicativo. Nessun fotogramma viene inviato al modello. Alla fine del video il lettore si ferma. Tocca la scheda per leggere la notizia completa con video, testate e riscontri. Le altre notizie compaiono a sinistra o sotto l’articolo sugli schermi stretti. **Chiedi** usa la notizia e i riscontri disponibili.

In **Fonti, orari e motore AI** scegli tra aggiornamento manuale, intervallo da 1 a 24 ore e orari italiani (inizialmente 08:00 e 19:00). In modalità manuale premi Aggiorna per avviare le nuove ricerche. Gli aggiornamenti programmati funzionano a browser chiuso. Di norma News eredita `OPEN_YT_AI`. La scelta di Luna o NVIDIA nelle preferenze si applica solo alle News e richiede il relativo fornitore configurato.

### Scelta del modello sul server

Una sola variabile, `OPEN_YT_AI`, sceglie il fornitore e il modello per **In breve**, **Chiedi** e **Verifica argomento**, inclusi la pianificazione della ricerca e il controllo finale. Il browser non può cambiare questa impostazione. Le vecchie variabili per singola funzione vengono ignorate.

Modifica il file privato `.env` nella radice del progetto, già ignorato da Git. Assegna al file permessi `600` e come proprietario l’utente del servizio. L’impostazione predefinita usa [Nemotron 3.5 Super VL 120B](https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/modelcard) tramite NVIDIA Build.

```dotenv
OPEN_YT_AI=nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b
```

Per cambiare motore, sostituisci il valore con `nvidia:autore/modello` o `cli:modello`, ad esempio `OPEN_YT_AI=cli:gpt-6-luna`. La variabile di processo prevale sul file. Il server rilegge il file per ogni nuova richiesta, senza riavvio. Le operazioni già in corso mantengono il proprio modello. Se cambi modello o livello di ragionamento, il server rigenera la sintesi alla richiesta successiva. Ricarica la pagina per sostituire una guida già aperta. In caso di errore il server non passa automaticamente all’altro fornitore.

- **NVIDIA Build** richiede `NVIDIA_API_KEY` e un modello Chat Completions che gestisca la lunghezza del testo e produca JSON. Il server richiede `enable_thinking=false`. Se il modello rifiuta il formato strutturato, riprova con il formato indicato nel prompt sullo stesso endpoint.
- **Codex CLI** richiede l’accesso al modello per l’utente del servizio. Controlla con `codex login status`. Per le risposte progressive serve una versione di Codex CLI con supporto per `codex app-server --stdio`. Il programma gira sul server e invia i dati al servizio di Codex. Il percorso predefinito è `~/.local/bin/codex`, personalizzabile con `OPEN_YT_CODEX`. Il livello di ragionamento predefinito è `OPEN_YT_CODEX_EFFORT=low`. Ogni esecuzione usa una directory temporanea privata con un collegamento ad `auth.json` in `$CODEX_HOME` (di norma `~/.codex`). La directory viene rimossa al termine. Shell e ricerca web diretta della CLI sono disattivate. Per entrambi i fornitori la ricerca delle fonti è eseguita dal server.

## Avvio

Servono Node.js 22 o successivo e un binario yt-dlp aggiornato con supporto EJS. Metti il binario in `.runtime/yt-dlp` o imposta `OPEN_YT_YTDLP` al suo percorso. Il processo ascolta su loopback.

```sh
npm ci
npm test
npm start
```

Per impostazione predefinita l'app è su `http://127.0.0.1:8186` e i dati sono in `.data/`. Imposta `OPEN_YT_ORIGIN` all'indirizzo HTTPS pubblico del reverse proxy e `OPEN_YT_DATA_DIR` a una directory privata del servizio. Su questo host il servizio `open-yt.service` usa `/var/lib/open-yt` e Caddy espone [NanniTube](https://yt.84.8.251.138.nip.io). I file della configurazione sono in `deploy/`.

## Accesso privato con Google

NanniTube consente l'accesso a un solo account Google. L'accesso e il consenso a YouTube avvengono sul sito di Google. Tutti i dispositivi autorizzati usano lo stesso account YouTube.

1. Abilita YouTube Data API v3 nel progetto Google Cloud e configura il consenso. Se il progetto è esterno e in modalità di test, aggiungi il proprietario agli utenti di test.
2. Crea un client OAuth **Applicazione web**. Nella sezione **URI di reindirizzamento autorizzati** registra l'origine esatta di NanniTube seguita da `/auth/google/callback`. Per questa installazione l'URI è `https://yt.84.8.251.138.nip.io/auth/google/callback`. Per lo sviluppo locale usa `http://127.0.0.1:8186/auth/google/callback`. Lascia vuote le origini JavaScript.
3. Salva il JSON del client come `google-web.json` nella directory privata dei dati, con permessi `600` e proprietario l'utente del servizio. Il file deve avere le proprietà `web.client_id` e `web.client_secret`.
4. Configura `OPEN_YT_OWNER_EMAIL` con il solo indirizzo Gmail autorizzato e `OPEN_YT_ORIGIN` con l'origine registrata. Su questo server sono in `/etc/open-yt.env`. Riavvia il servizio dopo aver modificato le variabili.
5. Apri **Accedi con Google**, seleziona l'account autorizzato e consenti l'accesso a YouTube. Al primo accesso il server verifica l'email e salva l'identificativo Google `sub` in `owner.json`. In seguito devono coincidere entrambi. L'app rifiuta l'accesso se manca la configurazione.

Il server conserva i token in `google-account.json` e rinnova l'accesso a YouTube quando necessario. Se Google richiede di autorizzare nuovamente l'app, apri **Account → ingranaggio → Rinnova accesso a YouTube**. La sessione del browser dura fino a 90 giorni. **Esci da questo browser** termina solo quella sessione. L'identificativo del proprietario rimane memorizzato. Se Safari e l'app installata sulla schermata Home usano spazi separati, accedi con lo stesso account in entrambi.

Le vecchie sessioni del browser, i codici di abbinamento e le credenziali TV non consentono di entrare. Il servizio non importa cookie YouTube. La cronologia usa il client TV di YouTube con il token OAuth web. Le modifiche alle playlist di proprietà dell'account usano YouTube Data API v3.

[OAuth Google per applicazioni web](https://developers.google.com/identity/protocols/oauth2/web-server) · [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [YouTube Data API per le playlist](https://developers.google.com/youtube/data/guides/implementation/playlists)

## Verifica su iPhone

Apri un video a schermo intero, poi prova **Solo audio** con due elementi in coda e lascia l'iPhone bloccato durante il passaggio al successivo. Dopo aver collegato YouTube, riproduci un video nuovo e verifica la cronologia nell'app ufficiale. Aggiungi un video a una playlist modificabile da NanniTube, controlla il risultato nell'app YouTube e poi prova una modifica da YouTube seguita da **Aggiorna** in NanniTube.
