# NanniTube · Guida all’uso

Per installare e configurare il server, consulta il [README in inglese](../README.md).

[Desktop](#desktop-e-passaggio-tra-dispositivi) · [Lettore](#usare-il-lettore) · [Coda](#coda-e-riproduzione-automatica) · [Rapidi](#rapidi) · [Music](#music) · [News](#news) · [In breve e verifica](#punti-chiave-e-verifica)

## Accesso a YouTube

Se YouTube richiede una nuova autorizzazione, scegli **Rinnova accesso a YouTube** nella schermata interessata o in **Account** e conferma con lo stesso account Google. La sessione del browser in NanniTube dura 90 giorni. L’autorizzazione di Google può scadere prima.

Se il rinnovo viene richiesto ogni settimana, controlla il progetto in [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience). Per i progetti esterni in **Testing**, [Google limita a sette giorni le autorizzazioni per YouTube](https://support.google.com/cloud/answer/15549945). Per togliere il limite puoi scegliere **Pubblica app** e poi rinnovare l’accesso. In produzione, anche utenti esterni all’elenco di test possono avviare il consenso Google. NanniTube continua a consentire l’accesso solo all’account configurato.

## Desktop e passaggio tra dispositivi

La vista desktop si attiva da 1000 pixel di larghezza, oppure da 800 con un puntatore preciso come il mouse. Puoi comprimere il menu laterale e scegliere la griglia o l’elenco. Il browser ricorda entrambe le preferenze. I filtri della Home agiscono sui contenuti già caricati. I commenti sono già aperti sotto il video. Coda e suggerimenti restano a destra.

Usa **Indietro** e **Avanti** del browser oppure i gesti del trackpad o del telefono. Su desktop, quando il browser supporta `scrollend`, una freccia segue il gesto dal bordo sinistro per tornare indietro e da quello destro per andare avanti. Su Safari uno scatto veloce cambia pagina subito. Con un movimento lento la freccia segue le dita e la pagina cambia solo al rilascio, se la freccia è ancora visibile. Per annullare, inverti la direzione finché la freccia scompare. Negli altri browser con `scrollend` il cambio avviene al rilascio o alla fine dello scorrimento. Senza `scrollend` resta la navigazione nativa. Le pagine e le ricerche si riaprono senza ricaricare il sito. Su desktop, se il cambio di pagina richiede più di 500 ms, in alto compare una barra rossa già parzialmente riempita.

Se hai aperto un video dalla Home, tornando indietro lo ritrovi nel mini-player. Se dal video hai aperto un canale, torni al lettore nella stessa modalità e posizione di scorrimento.

Sul desktop, passa il mouse sull’altoparlante accanto a “Successivo” per regolare il volume. Le frecce ↑ e ↓ lo regolano a passi del 5%. Fai clic sull’altoparlante o premi `M` per disattivare e riattivare l’audio. Il browser ricorda volume e muto solo in locale. Sul telefono il volume resta quello del dispositivo, anche quando usi “Passa qui”.

Con `Spazio` o `K` metti in pausa o riprendi. Premi `0` per tornare all’inizio del video. Usa ← e → oppure `J` e `L` per saltare indietro e avanti di 10 secondi. Premi `I` per passare al mini-player e tornare al lettore. Le scorciatoie funzionano anche fuori dal lettore, tranne quando scrivi, scegli una voce da un menu a tendina o usi una finestra di dialogo. Premi `/` per cercare e usa le frecce e Invio per scegliere un suggerimento.

Premi `,` per tornare indietro di un fotogramma e `.` per avanzare di uno. Se il video è in riproduzione, il primo tocco lo mette in pausa e sposta già il fotogramma. Passa il mouse sulla barra di avanzamento o trascina il cursore per vedere il tempo e, quando YouTube le fornisce, le miniature della scena.

Premi `T` o scegli **Modalità cinema** accanto a **Schermo intero** per allargare il lettore fino ai bordi della pagina. La barra superiore resta disponibile e il titolo appare subito sotto il video. Scorri verso il basso per leggere i commenti. Premi `T` o `Esc` per tornare alla vista normale. Con `F` attivi o disattivi lo schermo intero.

Su Mac, durante la riproduzione, premi `⌘R` nella pagina per aggiornare il catalogo senza interrompere il video, anche nel mini-player. Funziona se il browser consente alla pagina di gestire la scorciatoia. In pausa, `⌘R` mantiene il comportamento del browser. Per una ricarica completa usa il pulsante di ricarica del browser o `⌘⇧R` nei browser che lo supportano.

Se ricarichi la scheda con un video aperto, il lettore torna alla stessa vista e allo stesso punto. Se avevi messo in pausa, resta in pausa. A schermo intero il video riempie subito la finestra. Se il browser richiede un gesto per ripartire, scegli **Riprendi** o premi `Spazio`. Se il video è già in riproduzione e vedi ancora le barre del browser, premi `F`.

Apri NanniTube con lo stesso account sul secondo dispositivo e scegli **Passa qui**. Il lettore riprende dalla posizione condivisa, anche in Music. Su desktop i brani in modalità Audio restano in Audio. Gli altri contenuti ripartono in video. Trasferisce la playlist e gli elementi già caricati in coda (fino a 100), la cronologia della coda, l’ordine casuale, la ripetizione e la riproduzione automatica.

L’account ha una sola riproduzione attiva. Quando il nuovo lettore parte, anche se scegli un altro video, il precedente si ferma. Se il primo dispositivo è offline o il sistema ha sospeso la webapp, riceverà il comando alla riconnessione. Puoi mettere in pausa per riprendere più tardi. La × del mini-player attivo chiude la sessione condivisa e svuota la coda.

Il server aggiorna la posizione ogni quattro secondi circa durante l’ascolto e alla pausa. Salva l’ultima sessione in `playback.json` nella directory dati. Ogni dispositivo apre il proprio stream usando la sua sessione di accesso.

## Usare il lettore

- Sul telefono e sul computer i brani partono in **Audio**, anche quando YouTube li identifica come musica in Home, nella ricerca, nelle playlist o in coda. Per vedere il videoclip, apri il lettore e scegli **Video** in alto a destra. In una coda mista, dopo un brano il primo video non musicale torna in modalità **Video**.
- Durante la riproduzione, se il video è visibile nella pagina o a schermo intero, NanniTube chiede al dispositivo di mantenere acceso lo schermo. In pausa, in background, nel mini-player e in modalità audio tornano a valere le impostazioni del dispositivo.
- Se YouTube fornisce i **capitoli**, la barra si divide in segmenti. Tocca vicino all’inizio di un segmento per saltare al minuto esatto oppure premi il titolo accanto al tempo trascorso e scegli un capitolo dall’elenco. Trascina il cursore per spostarti liberamente.
- Per trovare i **punti più rivisti**, passa il mouse sulla barra o trascina il cursore. Se YouTube fornisce i dati per il video, sopra la barra compare una curva. I picchi più alti indicano le parti riviste più spesso.
- Nel lettore aperto la barra rossa indica la posizione corrente. Il grigio chiaro mostra i tratti già caricati dal browser e il grigio scuro quelli ancora da caricare. Quando il video è visibile, contano solo gli intervalli in cui audio e immagini sono entrambi disponibili. Durante il caricamento compare un indicatore circolare al posto dell’icona Play/Pausa, anche nel mini-player. Il motivo dell’attesa resta disponibile per i lettori di schermo.
- Su desktop, fai clic sul video aperto per mettere in pausa o riprendere. Con un doppio clic entri o esci dallo schermo intero. Sul telefono, tocca il video o la copertina per mostrare o nascondere i comandi e usa il tasto Play/Pausa per mettere in pausa o riprendere. Quando riprendi il video, i comandi iniziano a scomparire dopo mezzo secondo. Se li richiami, restano visibili per tre secondi.
- Tocca due volte a destra del video per avanzare di 5 secondi o a sinistra per tornare indietro di 5 secondi. Finché vedi il totale sul video, ogni altro tocco sullo stesso lato aggiunge 5 secondi al salto.
- Dall’ingranaggio puoi scegliere la velocità e, in modalità video, la risoluzione. Su desktop trovi l’ingranaggio nella barra in basso. Ogni nuovo contenuto parte a 1× con la qualità automatica. Le impostazioni restano attive durante la pausa e passando da video ad audio e viceversa.
- In **Account → Lingua del player** puoi scegliere la lingua preferita per questo browser. **Sistema** segue la lingua del dispositivo indicata dal browser. La preferenza si applica al titolo, alla descrizione, ai sottotitoli e alle traduzioni dei commenti. Ogni video parte con l’audio originale, se disponibile.
- Dall’ingranaggio, **Traccia audio** cambia la lingua del video in corso senza perdere il punto di ascolto. Anche il titolo e la descrizione si aggiornano nella lingua scelta, quando YouTube la offre. Il cambio di traccia vale solo per il video in corso.
- In modalità video, usa **Sottotitoli** per mostrare o nascondere il testo. I sottotitoli partono spenti a ogni nuovo video. Quando li attivi, NanniTube dà la precedenza alla lingua del player e segue i cambi di traccia, se i sottotitoli sono disponibili.
- Trascina il cursore rosso per scegliere un punto e rilascialo per confermare.

### Picture in Picture e schermo intero

- Sui dispositivi compatibili, tocca **Picture in Picture** a sinistra di **Schermo intero** per aprire il video nella finestra flottante del sistema. Puoi cambiare app o ridurre il lettore. Tocca di nuovo il pulsante per tornare alla visione nella pagina.
- Su desktop puoi aprire **Picture in Picture** anche dal mini-player, con il pulsante accanto alla X. Per ridimensionare la finestra PiP trascina un angolo esterno. Il browser e il sistema operativo stabiliscono le dimensioni minime e massime.
- Se il PiP dell’app aggiunta al Dock da Safari non si ridimensiona, tieni premuto **⌥ Opzione** mentre fai clic sul pulsante PiP e scegli **Apri in Safari**. La stessa opzione compare se l’app installata su iPhone, iPad o Mac non riesce ad aprire il PiP. Il video si apre in pausa alla stessa posizione. Premi Play, poi **Picture in Picture**. Se Safari non si apre, usa **Copia link con posizione** e incollalo in Safari.
- Con un video aperto in grande ruota il telefono in orizzontale per allargare il lettore. Riportalo in verticale per tornare alla vista normale. Home, canali, mini-player e modalità audio mantengono l’interfaccia verticale. Se il browser non permette di bloccare l’orientamento, le barre di sistema possono comunque ruotare.
- **Schermo intero** mantiene i comandi di NanniTube. Su iPhone disattiva il blocco orientamento nel Centro di Controllo e gira il telefono. Se iOS non consente lo schermo intero per il lettore, il video occupa tutta la finestra disponibile. Le barre di sistema restano sotto il controllo di iOS.

### Qualità e riproduzione in background

- In **Video**, la qualità **Auto** parte fino a 720p sul telefono e fino a 1080p sul computer. Se il browser segnala risparmio dati o una connessione lenta, parte fino a 480p. Se il caricamento si blocca, prova risoluzioni inferiori. Dal menu **Qualità** puoi scegliere una risoluzione disponibile o **Massima**, quando presente.
- Sul telefono **Audio** scarica solo la traccia sonora, anche durante i tentativi automatici. Passando da Video ad Audio, NanniTube rilascia il flusso video.
- Quando metti l’app in background senza Picture in Picture, NanniTube mette in pausa le immagini e conserva il flusso video. Al ritorno riallinea l’immagine all’audio. Se il punto raggiunto non è più in memoria, il browser può dover caricare nuovi dati.
- Su iPhone e iPad, anche nell’app installata, il lettore prepara un flusso diretto per il prossimo brano in modalità Audio o a schermo bloccato. Se il caricamento si blocca dopo i metadati, può cambiare formato senza attendere lo sblocco. Per riprendere da un punto salvato, per i video in primo piano e su Safari per Mac usa prima HLS. Se la durata dell’audio risulta doppia, usa la durata indicata da YouTube o dalla traccia video per riconoscere la fine e proseguire con la coda.
- Quando avvii un video, il lettore attende il primo fotogramma prima di lasciar avanzare l’audio, se il browser lo consente. Su iPhone e iPad in qualità automatica, se HLS si blocca il lettore prova subito il file MP4 con audio e video, mantenendo la traccia audio scelta. Se l’audio si blocca, ferma anche il video e segnala la pausa alla schermata di blocco. Prima di ricaricare la traccia, prova a farla ripartire dallo stesso punto usando i dati già scaricati. Se il dispositivo richiede un altro tocco, premi **Play**. Se il video resta bloccato dopo i tentativi automatici, il lettore va in pausa. Premi **Play** per riprendere se l’immagine è arrivata nel frattempo oppure **Riprova** per riaprire lo stream.
- All’avvio della riproduzione e quando l’app passa in background, il lettore richiede **Precedente** e **Successivo** sulla schermata di blocco. Puoi cambiare posizione con la barra temporale. I controlli effettivamente visibili dipendono dal sistema.
- Su iPhone, senza Picture in Picture, in background rimane attivo solo l’audio. Se iOS segnala un’interruzione, il lettore aspetta che finisca e prova a riprendere dallo stesso punto. Se iOS blocca il tentativo in background, il lettore riprova al ritorno nell’app. Un comando di pausa dal lettore o dalla schermata di blocco annulla la ripresa automatica.

### Dettagli, commenti e navigazione

- Sotto il titolo e il canale trovi le prime tre righe della descrizione. Se il testo è più lungo, tocca **Mostra altro** per leggerlo tutto e vedere i conteggi esatti. Tocca **Mostra meno** per tornare all’anteprima. I link nella descrizione aprono l’indirizzo completo in una nuova scheda, anche quando YouTube abbrevia il testo. Tocca il nome o l’immagine del canale per aprirlo nel catalogo.
- **Mi piace** registra il video nella raccolta **Video piaciuti** di YouTube. Il pollice in su si riempie dopo la conferma. Il conteggio pubblico è quello restituito da YouTube. L’icona di condivisione apre il menu del telefono o copia il link. Tocca il segnalibro per scegliere una playlist o **Guarda più tardi**.
- Commenti e risposte appaiono in lingua originale. Tocca **Traduci** sotto un singolo commento o una risposta per chiedere a YouTube la traduzione nella lingua del player. Tocca **Mostra originale** per tornare al testo di chi ha scritto il commento.
- Sul telefono tocca l’anteprima **Commenti** per aprire l’elenco. Puoi ordinare i commenti per popolarità o data. Scorrendo verso il fondo ne carichi altri in automatico. Tocca un riferimento come **1:23** per saltare a quel punto. I suggerimenti sotto l’anteprima rimangono disponibili anche con la riproduzione automatica disattivata.
- Tocca il nome o la foto dell’autore di un commento per aprire il suo canale. Il pulsante **Mi piace** sotto il testo o la GIF invia il voto a YouTube. Il pollice si riempie quando YouTube lo conferma.
- **Account** mostra cronologia e playlist. Apri l'ingranaggio per rinnovare il consenso a YouTube o uscire da questo browser. La lente cerca titoli e accetta link YouTube.
- Su telefono, trascina dal bordo sinistro verso destra per tornare alla pagina precedente da un canale, una playlist, la ricerca o la cronologia. Puoi vedere in anteprima la pagina di provenienza e annullare il gesto tornando indietro con il dito.
- Nei canali ogni video occupa una riga, con la miniatura a sinistra. Scorri sui video per cambiare scheda oppure trascina la barra delle schede per trovare quella che cerchi. Ogni scheda ricorda la posizione di lettura.
- Sul computer apri il menu accanto al video con i tre puntini. Sul telefono tieni premuta la copertina. Per rimuovere un consiglio scegli **Non mi interessa**, se disponibile. La scheda viene rimossa solo quando YouTube conferma la richiesta. NanniTube non conserva una lista locale di esclusioni.
- Per passare tra Home, Music, News e Account, tocca una scheda oppure trascina il dito lungo la barra inferiore e rilascialo sulla scheda che vuoi aprire. Per annullare, torna alla scheda di partenza o sposta il dito sopra la barra prima di rilasciarlo.
- Ogni scheda conserva la pagina aperta, i risultati caricati e la posizione di scorrimento. Tocca di nuovo la scheda attiva per tornare alla schermata principale o risalire in cima. La ricerca mostra le ultime sei ricerche finché la pagina rimane aperta. Tocca la × accanto a una voce per eliminarla.
- Riduci il lettore con la freccia in alto oppure trascina verso il basso dal video, dalla copertina, dal titolo o dai comandi. Sul telefono il video segue il dito. Basta trascinarlo per 72 pixel o fare un gesto rapido più breve. Al rilascio si aggancia in basso a destra con la coda richiusa. Riporta il dito al punto di partenza per annullare. La freccia in alto richiama invece l’angolo scelto manualmente. Nei commenti, su telefono in verticale, puoi continuare a controllare il video in alto. Nel mini-player video la linea rossa indica solo l’avanzamento. Per spostarti nel video, tocca l’immagine fuori dai comandi e usa la barra del lettore aperto. Il pulsante centrale mette in pausa o riprende la riproduzione. Per chiudere il mini-player, interrompere la riproduzione e svuotare la coda, premi **×** o `Esc`. Se la coda è aperta, il primo `Esc` la richiude.
- In modalità **Audio**, quando riduci il lettore trovi la stessa barra di Music, anche per i video. Puoi spostarti nella traccia, aprire la coda e cambiare brano. Tocca la copertina o il titolo per riaprire il lettore.
- Trascina il video del mini-player o la barra del titolo e rilascia per agganciarlo all’angolo più vicino. Con la tastiera puoi usare Alt e le frecce quando il mini-player ha il focus. Il browser ricorda l’angolo scelto.

### Iscrizioni, raccolta e cronologia

- Sotto il video o nella pagina del canale, scegli **Iscriviti**. Per annullare, premi **Iscritto** e conferma. La campanella permette di scegliere tutte le notifiche, quelle personalizzate o nessuna. Apri **Iscrizioni → Canali seguiti** per gestire l’elenco. In ricerca puoi selezionare **Canali**, oppure filtrare i video per data e durata.
- Da **Account** o **Playlist** scegli **+ Nuova playlist**. Il valore iniziale è **Privata**. Puoi cambiare titolo, descrizione e visibilità con **Modifica playlist**. **Elimina playlist** chiede conferma prima di cancellarla da YouTube.
- Con **Salva** puoi creare una playlist senza uscire dal lettore. Per un video singolo, le spunte indicano in quali playlist lo hai già salvato. Aggiungi o togli le spunte e premi **Salva**. Quando salvi più video dalla coda, le spunte scelgono solo le destinazioni in cui aggiungerli.
- Nelle playlist personali usa la × per rimuovere una voce, oppure scegli **Sposta in un’altra playlist** dal menu. Prima viene confermato il salvataggio nella destinazione, poi viene rimossa la voce di partenza. Per le playlist di altri puoi scegliere **Salva nella raccolta** o **Rimuovi dalla raccolta** quando YouTube lo consente.
- In una playlist o in Cronologia puoi cercare e ordinare i video caricati. Scorri per caricarne altri. Per cambiare l’ordine su YouTube, torna a **Ordine originale**, svuota la ricerca e trascina la maniglia a sinistra del video. Puoi anche selezionarla e usare le frecce su e giù. La stessa maniglia funziona nella coda per i contenuti in attesa.
- Da **Account** apri **Guarda più tardi** o **Video piaciuti** e premi la × per rimuovere una voce. Nel lettore scegli **Mi piace** o **Non mi piace**. Premi di nuovo il pollice selezionato per togliere il voto.
- In **Cronologia** la × rimuove un singolo video. **Sospendi cronologia** e **Riattiva cronologia** cambiano la registrazione delle visualizzazioni su YouTube. Il browser continua a ricordare le posizioni di ripresa. **Cancella cronologia** richiede conferma e riguarda l’intero account YouTube su tutti i dispositivi.
- Nei suggerimenti, **Non consigliare questo canale** invia la preferenza se YouTube offre il comando. Per riprodurre un video subito dopo quello corrente, apri il menu e scegli **Riproduci subito dopo**.
- In **Commenti** puoi pubblicare un commento pubblico, leggere le risposte o aggiungerne una. Se Google richiede un consenso aggiuntivo, scegli **Autorizza commenti**. Per togliere un Mi piace a un commento premi di nuovo il pollice.

### Coda e riproduzione automatica

- Tocca un video o un brano per riprodurlo al posto di quello corrente. Anche in Music e nelle playlist, il singolo tocco lascia la coda invariata.
- Sul computer passa il mouse sulla scheda del video per far comparire **+**. Sul telefono il pulsante **+** è già visibile. Premilo per aggiungere il video in fondo alla coda. Tieni premuto per 0,6 secondi per riprodurlo subito dopo quello corrente. Il pulsante si ingrandisce e un cerchio si riempie attorno all’icona. La conferma indica **In fondo** per il tocco breve e **Prossimo** per la pressione lunga. La scelta vale anche in ordine casuale. Se il lettore è in pausa rimane in pausa. Se è chiuso, il primo elemento della coda parte nel mini-player.
- Per avviare una raccolta, premi **Riproduci in ordine** o le frecce incrociate per l’ordine casuale. Entrambi i comandi sostituiscono la coda con i primi 100 elementi caricati al massimo. Scorri verso il fondo per caricare altri risultati prima di avviare.
- In **Coda**, **Riproduzione automatica** è attiva per impostazione predefinita. Al termine dell’ultimo elemento, il lettore prova ad avviare un contenuto simile suggerito da YouTube. Gli elementi aggiunti manualmente e la ripetizione hanno la precedenza. La scelta resta salvata sul dispositivo.
- Con l’app in primo piano, alla fine di un video hai 5 secondi per scegliere. **Vai subito** avvia il prossimo contenuto in coda o il suggerimento di Autoplay. **Resta qui** lascia il video fermo alla fine e conserva la coda, la cronologia e le impostazioni. Se non scegli, il prossimo contenuto parte da solo. Se blocchi lo schermo o passi a un’altra app, il lettore avvia il contenuto successivo senza conto alla rovescia. Anche nella barra audio, in Music e con la ripetizione del singolo video la riproduzione prosegue senza attesa.
- Per i video, NanniTube riordina i **Suggeriti** di YouTube sul dispositivo. Confronta parole e nomi nei titoli, canale e formato con il video in corso e con quello da cui è partito l’autoplay. Se scegli un altro video, la sequenza riparte da lì. L’autoplay salta i video riprodotti di recente nella sessione. A parità di pertinenza vale l’ordine di YouTube. La Home conserva il suo ordine.
- Nel lettore audio e nella coda le frecce incrociate mescolano i contenuti in attesa. Disattivandole si ripristina l'ordine originale. Il tasto di ripetizione passa da spento a ripeti coda, ripeti singolo e di nuovo spento.
- Quando la coda è vuota, trovi Autoplay e ripetizione nelle impostazioni del video. Dal primo elemento aggiunto, premi il titolo nel mini-player per aprire o richiudere la coda. La coda segue il video mentre lo sposti. Con il lettore aperto la trovi sopra i suggerimenti, a destra su desktop e sotto i dettagli sul telefono. La riga evidenziata indica il contenuto in riproduzione. Tocca una riga precedente per tornare indietro.
- In **Coda**, premi **Salva** e scegli la playlist di destinazione per aggiungere una volta ogni video dell’elenco, inclusi quelli già riprodotti. Lascia aperta la finestra fino alla fine del salvataggio.
- Nella coda, tocca la freccia verso l'alto per scegliere cosa riprodurre subito dopo. Per rimuovere un brano, scorri sulla riga verso destra o sinistra e rilascia quando **Rimuovi** diventa rosso. **Annulla** ripristina l'ordine dopo uno spostamento, una rimozione o lo svuotamento della coda. Quando la coda si svuota, **Annulla** compare per sei secondi. Negli altri casi resta disponibile fino alla modifica successiva, al cambio di brano o alla chiusura della coda.

### Cronologia e ripresa

- **Home → Per te** nasconde i video finiti e quelli che segni come visti. Puoi ancora trovarli nella ricerca, nei canali, nelle iscrizioni e nelle playlist. I Rapidi e Music restano invariati.
- Dopo il riassunto, in fondo a **In breve**, tocca **Segna come visto su YouTube**. Trovi lo stesso comando nel menu con i tre puntini o tenendo premuta una copertina. Il lettore resta al punto attuale. Il comando registra la visione e invia la posizione finale a YouTube. La conferma appare solo quando il video risulta al 100% nella Cronologia di YouTube. Se manca la conferma, puoi riprovare. NanniTube non conserva un elenco separato dei video segnati. YouTube può comunque consigliarli di nuovo.
- Le miniature mostrano una barra rossa per la parte già vista. Nella Home e nei risultati di ricerca, tocca il nome sulla copertina per aprire il canale. Sotto il titolo trovi le visualizzazioni e la data di pubblicazione, quando disponibili. Tocca un video per riprendere da dove ti eri fermato. I video finiti ricominciano da zero.
- Quando scegli di nuovo un brano, parte da 0:00. Vale per i contenuti aperti da Music e per quelli che YouTube identifica come musica anche nelle altre viste. Pausa, mini-player e **Passa qui** mantengono il punto di ascolto.
- NanniTube conserva nel browser fino a 200 posizioni per account collegato. Se YouTube fornisce solo la percentuale vista, l'app stima il punto di ripresa dalla durata.
- Con YouTube collegato, l'app invia la posizione durante la riproduzione, alla pausa e al cambio di video dopo almeno quattro secondi di visione. Il lettore mostra un avviso se YouTube non conferma l’invio. L'aggiornamento nell'app ufficiale dipende da YouTube.

All'apertura, l'app carica in parallelo i suggerimenti di Home, Music e Iscrizioni, poi le anteprime di Account. Prepara anche le prime copertine senza avviare gli stream. Il server riutilizza le prime pagine dello stesso account per due minuti e il browser le mostra subito anche dopo la scadenza. Dopo quattro minuti per i feed e 90 secondi per le anteprime di Account, il ritorno alla scheda avvia un aggiornamento in sottofondo. I nuovi suggerimenti compaiono alla visita successiva se sei in cima e non hai caricato altre pagine. Trascina verso il basso per richiedere nuovi suggerimenti subito.

## Rapidi

Tieni premuto un video o una playlist e scegli **Aggiungi a Rapidi**. Sul computer puoi anche usare il tasto destro. I **Rapidi** compaiono in cima a **Per te** in una fila di copertine quadrate. Scorri di lato per vederli tutti.

- In basso sulle copertine delle playlist, tocca **Play** per partire in ordine o le **frecce incrociate** per mescolare i primi 100 contenuti disponibili. Tocca il centro della copertina per aprire la playlist.
- Per cambiare l’ordine, tieni premuta una copertina finché si solleva, trascinala a destra o sinistra e rilasciala. Avvicinala al bordo per scorrere lungo la fila. Con la tastiera seleziona la copertina con Tab e usa Alt insieme alla freccia sinistra o destra.
- Per aprire il menu, tieni premuta la copertina e rilasciala senza spostarla. Scegli **Rimuovi da Rapidi** per toglierla. Quando la fila è vuota, scompare.
- NanniTube condivide i Rapidi e il loro ordine tra i dispositivi dello stesso account. Al primo accesso da ciascun browser unisce i vecchi Rapidi a quelli già presenti, senza duplicati. I Rapidi restano separati dalla libreria e dalle playlist di YouTube.

## Home e ricerca

In **Home** scegli **Per te** per i video, i mix e le playlist consigliati da YouTube oppure **Iscrizioni** per i video dei canali che segui. Le due viste ricordano separatamente lo scorrimento. Tocca la copertina per avviare il video. Tocca il nome del canale per aprirlo. Scorri a destra o sinistra sul canale per passare tra Home, Video, Live, Podcast, Uscite, Playlist e Post quando disponibili. L’app nasconde gli Short riconosciuti dai dati di YouTube. Se manca l’etichetta, nelle playlist, nella cronologia e nella ricerca con account Google filtra anche i video verticali fino a tre minuti quando sono disponibili le dimensioni. Per riprodurre un mix o una playlist in ordine o in modalità casuale, apri prima la raccolta.

In **Per te** NanniTube mantiene l’ordine della riga **Consigliati** che YouTube invia al tuo account per la versione TV. Mostra anche i mix e le playlist delle altre sezioni della Home. Quando ci sono più raccolte nella stessa fila, scorri in orizzontale per vederle tutte. I suggerimenti possono differire da quelli dell’app YouTube sul telefono e di youtube.com.

In **Cerca** le parole digitate vengono inviate a YouTube per i suggerimenti. Tocca una proposta per cercarla oppure la freccia per completare il testo. Con **Tutti** vedi sia video sia playlist. Usa **Video** o **Playlist** per limitare la ricerca. Quando ti avvicini al fondo di un elenco, le pagine successive si caricano automaticamente.

## Music

**Brani per te** riunisce fino a 12 proposte in ordine di ascolto. Alterna artisti che conosci e scoperte vicine ai tuoi gusti. Tocca un brano per ascoltarlo, oppure usa **Riproduci** o **Mescola** per avviare tutta la selezione. Sul telefono vedi i primi sei brani. Premi **Mostra tutti** per leggere il resto dell’elenco.

Sotto l’artista trovi il formato della pubblicazione (singolo, EP, album o altro) e la data di uscita indicata dal distributore. Quando la data è incompleta compare l’anno, se disponibile. “Video del” indica la pubblicazione su YouTube. “Brano” e “Data n.d.” indicano rispettivamente che mancano il formato e la data.

**Mix e radio** raccoglie i mix di YouTube Music e le radio basate sui tuoi ascolti. **Playlist** riunisce le raccolte consigliate da YouTube e quelle della community. Tocca una copertina per iniziare ad ascoltare o il titolo per sfogliare i brani.

**Per avviare una radio**, fai clic destro sul brano o sul titolo nel lettore in basso e scegli **Avvia radio dal brano**. Sul telefono tieni premuto il brano per aprire lo stesso menu. La radio parte dal pezzo scelto. Se lo stai già ascoltando, continua dal punto in cui sei. La nuova coda sostituisce la precedente solo quando YouTube restituisce il brano e almeno un altro pezzo valido. La riproduzione casuale e la ripetizione del singolo brano si disattivano.

**Per orientare i suggerimenti**, tieni premuta la copertina di un brano in Music o fai clic destro sul computer. Nel menu trovi il motivo del suggerimento. Scegli **Più da questo artista** o **Meno da questo artista**. Con “Meno” scompare il brano indicato e gli altri dello stesso artista perdono priorità. Per annullare, apri lo stesso menu su un brano dell’artista e scegli **Annulla preferenza musicale**. Queste scelte valgono per i suggerimenti su questo dispositivo e lasciano invariati i Mi piace e le raccolte di YouTube.

**Ascolti e cronologia.** Il dispositivo considera significativo l’ascolto di almeno metà brano o 90 secondi. Se premi Avanti nei primi 15 secondi, il brano viene escluso localmente per 7 giorni. Quando aggiorni Music, le proposte apparse sullo schermo nei 3 giorni precedenti lasciano spazio ad altre, se disponibili. Per ogni account il browser usa fino a 500 ascolti significativi e 100 voci per ciascun altro tipo di segnale. Gli ascolti e le preferenze esplicite valgono per 90 giorni.

Per recuperare gli ascolti senza posizione di ripresa, il browser invia al server di NanniTube fino a 12 identificativi di brani ascoltati quando richiede Music. Il server li usa per le radio solo se li ritrova nella cronologia dell’account e li riconosce come musica. Consulta fino a 20 pagine e conserva fino a 500 voci in memoria per 15 minuti. Rilegge la pagina più recente all’aggiornamento. Gli ascolti molto vecchi o mancanti e le versioni con crediti diversi possono sfuggire ai filtri.

L’autoplay segue la radio, salta i doppioni riconoscibili e al termine cerca una nuova radio dall’ultimo brano. Se YouTube non offre altre proposte musicali, la riproduzione si ferma.

## News

Apri **News → + Fonti** per seguire un canale, i suoi Shorts, una playlist pubblica o un podcast. Puoi cercare un canale per nome, indirizzo o @handle e chiedere suggerimenti per tema. Le iscrizioni a YouTube restano invariate.

Il canale intero include già gli Shorts. Per seguire solo questi video apri **Shorts**, cerca il canale e premi **Aggiungi**. Puoi anche incollare il link alla scheda Shorts del canale. Se segui già il canale intero, usa **Scegli serie**, spunta **Shorts** e conferma con **Segui solo queste**. Puoi selezionare anche playlist e podcast dello stesso canale e cambiare la scelta con **Modifica serie**. News analizza una sola volta i video presenti in più raccolte.

Il primo controllo include tutti i video pubblici delle ultime 48 ore. Se la fonte non ne ha pubblicati, il server recupera una sola volta l’ultima uscita disponibile. I controlli successivi sono automatici e scaglionati ogni 45–75 minuti, anche con l’app chiusa. Se un controllo fallisce, il successivo riparte dall’ultimo controllo riuscito. L’analisi usa Chiedi a YouTube, il modello configurato e, quando servono, i [servizi di trascrizione](#trascrizioni). Può consumare quota e credito dei servizi.

In **Tutte** trovi le notizie in colonna. Tocca una categoria nella barra superiore per filtrare la rassegna. Gli approfondimenti raccolgono in capitoli i diversi aspetti della stessa vicenda.

In **News → Temi esclusi** trovi già **Sport**, **Clima**, **Sponsor** e **Pubblicità**. Tocca **+** su un suggerimento o scrivi un tema e premi **Escludi**. Il filtro vale per le notizie attuali e future di tutti i canali e lascia visibili le altre notizie dello stesso video. Tocca **×** sul tema per rimuovere il filtro. Le preferenze si sincronizzano tra i dispositivi.

Una notizia resta nella rassegna per 48 ore dalla pubblicazione. Se la prima analisi arriva dopo la scadenza, la dicitura **Recuperata** affianca la data originale e le 48 ore partono dal recupero. Una riscrittura o una fonte che ripete il fatto lascia invariata la scadenza.

Uno sviluppo significativo verificato riporta la notizia in cima e rinnova le 48 ore dalla pubblicazione dello sviluppo. Apri **Sviluppi** per leggere la cronologia a partire dalla tappa più recente. Gli orari indicano la pubblicazione delle fonti. I confronti in attesa di verifica non prolungano la visibilità. L’IA può perdere o collegare per errore alcuni sviluppi.

Un passaggio di un approfondimento può aggiornare una notizia o documentarne una tappa precedente. In **Sviluppi** trovi il passaggio pertinente e il minuto della fonte. Gli altri capitoli rimangono nell’approfondimento, che mantiene la propria scadenza. Se il passaggio ripete un fatto noto, la cronologia rimane invariata.

Apri un titolo per leggere la sintesi, la data con l’orario e tutte le etichette, comprese quelle già presenti nell’intestazione. La rassegna riunisce i contributi sullo stesso evento e può ricavare notizie distinte da un solo passaggio.

Per la copertina, News confronta titoli, didascalie e nomi dei file. Dà precedenza alle foto del fatto. Può anche mostrare un’immagine di contesto o un fotogramma del video. Se il video tratta più notizie, cerca il fotogramma nel passaggio pertinente. Con il risparmio dati attivo evita di aprire il video per cercare una foto. Se le immagini disponibili sono troppo piccole, la scheda mostra solo il testo.

Quando chiudi una notizia, la ritrovi in fondo all’elenco in **Già lette**, senza foto né anteprima. Vale anche per le singole categorie e per **Salvate**. Se ci sono nuovi sviluppi, la notizia torna tra quelle da leggere. Per rimetterla lì manualmente, riaprila e scegli **Opzioni notizia → Segna come da leggere**.

Sotto la sintesi, **Approfondimenti IA** propone fino a tre domande sulla notizia. Toccale per capire, ad esempio, perché è stata presa una decisione, come funziona una misura o quali conseguenze sono già documentate. Puoi tenere aperte più risposte insieme. Le domande arrivano dopo la sintesi e compaiono solo quando il materiale permette di aggiungere informazioni.

In **Fonti e verifiche** puoi confrontare i contributi originali e riprodurre ciascun video dal minuto indicato sulla miniatura. La verifica riguarda la singola frase indicata sotto la sintesi. Tocca la frase per leggere la motivazione e, se disponibili, gli estratti e i collegamenti alle fonti. La ricerca considera articoli datati entro sette giorni dalla pubblicazione del video. **Prove insufficienti** indica che i riscontri disponibili non permettono di concludere. Sintesi e valutazioni sono automatiche e possono contenere errori.

**Ora anche** indica un canale che si è aggiunto alla copertura della notizia dopo la tua lettura. In **Fonti e verifiche** trovi il nuovo canale evidenziato. Altri video dello stesso canale e documenti aggiunti durante la verifica lasciano invariato il conteggio. Canali diversi possono riprendere la stessa agenzia.

Con **Fonti → Rimuovi** interrompi il monitoraggio e cancelli dalla rassegna i contributi di quel canale.

## Punti chiave e verifica

Premi **In breve** per riassumere il video. La lettura dei sottotitoli e il riassunto partono solo al tuo comando. Per un problema temporaneo puoi toccare **Riprova** senza chiudere il video.

Sul telefono tieni premuta la copertina e scegli **In breve**. Sul computer trovi lo stesso comando nel menu dei tre puntini o passando il mouse sulla miniatura, accanto al pulsante della coda. Puoi leggere la sintesi e premere **Segna come visto su YouTube** senza avviare il video. Se scegli un minutaggio, il lettore si apre in quel punto con la stessa sintesi e il capitolo aperto.

La dicitura **Sunto di YouTube**, **Sunto di NVIDIA**, **Sunto di Luna** o **Sunto di Codex** indica chi ha generato il riassunto e i capitoli. Se NVIDIA interviene solo per selezionare i fatti, il sunto di YouTube mantiene la sua dicitura.

Accanto al livello di clickbait, tocca **Perché?** per leggere il motivo e **Nascondi** per richiuderlo. Sotto il sunto generale trovi i titoli dei capitoli. Tocca un titolo per leggere il riassunto e toccalo di nuovo per richiuderlo. Aprendo un altro capitolo si chiude il precedente. Durante la riproduzione si evidenzia il capitolo corrente senza aprirlo automaticamente. Sul desktop il pannello è nella colonna a destra, sul telefono prima dei commenti.

Sotto ogni riassunto trovi due schede chiuse, ciascuna con il numero di elementi disponibili. Tocca una scheda per aprirla, l’altra per cambiare vista o quella attiva per richiuderla.

- **Fatti** propone fino a tre affermazioni centrali per capitolo che puoi controllare con fonti pubbliche indipendenti dal video. Se chi parla racconta solo esperienze personali o esprime opinioni, il conteggio può restare a zero. Gli aneddoti restano nel riassunto. Tocca un orario per riascoltare il passaggio o **Verifica** sotto una frase per controllare solo quella.
- **Minutaggi** mostra i passaggi del tema. Scegli un orario per avviare il video da quel punto. Una linea verticale collega i passaggi consecutivi. Un’interruzione indica che il video passa ad altri argomenti prima di tornare al tema.

Puoi cambiare scheda senza avviare ricerche, interrompere la verifica o perdere i risultati finché tieni aperto **In breve**. **Ripeti verifica** controlla di nuovo la singola frase.

Per i video pubblici registrati, **In breve** usa **Chiedi a YouTube** con l’account collegato per ottenere la valutazione del titolo, il sunto, i capitoli, i minutaggi e le proposte per **Fatti** in una sola richiesta in italiano. Se il risultato è utilizzabile, NanniTube mostra la guida senza scaricare sottotitoli. Gli orari indicati da YouTube sono approssimativi.

Se la funzione manca o la risposta non supera i controlli su formato e minutaggi, il server recupera i sottotitoli e invia titolo, metadati e trascrizione al modello selezionato. In questo caso accetta soltanto orari presenti nella traccia. Se la prima traccia termina con oltre 45 secondi di anticipo, prova le altre lingue. Se il divario rimane o manca il titolo, il livello di clickbait risulta non valutabile.

Se ci sono proposte, il modello configurato riceve in un’unica richiesta le frasi insieme ai titoli e ai riassunti dei rispettivi capitoli. Seleziona dati misurabili ed eventi pubblici rilevanti che fonti indipendenti potrebbero confermare o smentire. Per esempio, se un ospite sostiene che i passeggeri dei treni sono aumentati del 20% in un anno, conta la cifra che sostiene. L’orario del suo viaggio personale resta fuori da **Fatti**. La selezione avviene durante la sintesi, senza cercare sul web o giudicare se le frasi siano vere. Se il modello non è disponibile per la selezione, **Fatti** resta vuota e puoi comunque leggere il riassunto e usare i minutaggi.

Per riconoscere chi parla, **In breve** confronta titolo e nome del canale con il parlato. Il modello usa il nome o lo pseudonimo quando il contesto lo conferma. Se il canale pubblica un’intervista o ripropone un filmato, chi parla può essere una persona diversa da chi ha pubblicato il video.

### Verifica delle fonti

Quando scegli **Verifica** su un fatto proposto da YouTube, NanniTube recupera i sottotitoli originali. Il modello configurato sul server confronta la frase scelta con il parlato e prepara le parole chiave per la ricerca. Se non riesce a ricondurre la frase al passaggio, la verifica si ferma prima della ricerca sul web. Per le guide generate dai sottotitoli, il modello prepara sia i fatti sia le parole chiave durante la sintesi. Se la guida scade, puoi aggiornare i punti chiave per ripetere la verifica.

Il risultato compare sotto la frase scelta. Tocca il numero di fonti per leggere gli estratti e aprire i link originali. Il modello valuta le fonti esterne senza vedere il parlato. Nel controllo finale confronta la tesi con le prove citate e rilegge i sottotitoli per interpretare citazioni, repliche e correzioni. Il sunto e le etichette della guida restano fuori dalla verifica.

Il server cerca pagine di istituzioni, università e testate selezionate usando DuckDuckGo, i riferimenti esterni di Wikipedia, i feed e l’archivio ANSA. Legge i passaggi pertinenti direttamente dalle pagine raggiungibili. Interroga OpenAlex e Crossref per gli abstract e, secondo l’argomento, anche PubMed, Banca Mondiale, data.europa.eu, ISTAT, il portale del Governo italiano e NASA. Per il PNRR e il debito comune può consultare anche un elenco di documenti della Camera, della Commissione europea e dell’Eliseo. Per la guerra in Ucraina e la dottrina nucleare russa può consultare anche il Centre for Eastern Studies, l’Arms Control Association e il Nuclear Transparency Inventory. Legge il contenuto online al momento della verifica.

Per la pressione fiscale e l’occupazione in Italia il server cerca anche le tavole allegate ai comunicati ISTAT. Mostra le percentuali annuali e calcola le variazioni degli occupati rispetto allo stesso mese degli anni precedenti, arrotondate a un decimale in milioni. Il link «Elaborazione NanniTube» apre la pagina da cui scaricare i dati. Per il recupero dell’evasione consulta anche la Camera e l’Agenzia delle entrate-Riscossione. Se manca la data di pubblicazione nei metadati di riproduzione, prova a recuperarla tramite YouTube Data API.

Il modello seleziona i passaggi tramite codici distinti dagli orari del video. NanniTube mostra il testo della fonte o i dati elaborati dalle tavole. Se la spiegazione ripete una cifra contestata o confonde un dato con la sua causa, il server può chiedere una precisazione sulle stesse prove. Il server scarta gli orari esterni al passaggio e le cifre assenti dal parlato selezionato. Il modello associa i verdetti alle affermazioni originali tramite il loro numero. Se negli estratti scelti manca la data completa, il server cerca un altro passaggio sullo stesso fatto che riporti giorno, mese e anno. Il modello ricontrolla la conclusione e la spiegazione sulle prove raccolte, compreso l’eventuale passaggio aggiuntivo. Se le prove sono insufficienti, può comunque mostrare un passaggio sullo stesso tema per il controllo manuale. I risultati dipendono dalle fonti accessibili e possono contenere errori. Apri i link per controllare i documenti originali.

### Trascrizioni

Il server privilegia i sottotitoli in italiano. Le trascrizioni automatiche possono contenere errori e non descrivono necessariamente quello che appare a schermo.

Per **In breve**, il server usa i servizi di trascrizione esterni solo quando YouTube conferma che il video è pubblico e la trascrizione manca o è incompleta. Per i video privati, non in elenco o di visibilità incerta usa solo i sottotitoli diretti di YouTube.

Il server prova nell’ordine FreeTranscriptAPI, TranscribeYouTube, OpenKrill, ScriptHaul e Subtext. Questi servizi ricevono il link o l’ID pubblico del video e vedono l’indirizzo IP del server.

Se il server è configurato per Apify Free e nessun servizio restituisce una traccia utilizzabile, NanniTube invia il link pubblico a OpenKrill tramite Apify. Ogni tentativo può usare fino a 0,003 $ del credito incluso. Se il server non riesce a confermare il piano Free, salta il tentativo. Un avviso color ambra segnala l’invio della richiesta durante la sintesi o la verifica di un fatto.

Se i sottotitoli recuperati da un servizio di riserva iniziano entro i primi 45 secondi e coprono almeno il 90% della durata ma manca il finale, **In breve** indica fino a quale minuto arriva la sintesi. La valutazione del clickbait resta sospesa.

**In breve** conserva le trascrizioni pubbliche in una cache compressa per sette giorni. Al limite di 32 MiB vengono eliminate prima quelle più vecchie. I riassunti dei video restano in memoria per un’ora.
