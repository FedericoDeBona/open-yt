# Open YT

Webapp privata per iPhone con riproduzione video, modalità Solo audio, coda e libreria YouTube. Il browser usa i controlli multimediali nativi. Il server apre gli stream YouTube con l'account Google collegato quando disponibile, usa yt-dlp come alternativa e inoltra gli intervalli HTTP richiesti dal player.

## Avvio

Servono Node.js 22 o successivo e un binario yt-dlp aggiornato con supporto EJS. Metti il binario in `.runtime/yt-dlp` o imposta `OPEN_YT_YTDLP` al suo percorso. Il processo ascolta su loopback.

```sh
npm ci
npm test
npm start
```

Per impostazione predefinita l'app è su `http://127.0.0.1:8186` e i dati sono in `.data/`. Imposta `OPEN_YT_ORIGIN` all'indirizzo HTTPS pubblico del reverse proxy e `OPEN_YT_DATA_DIR` a una directory privata del servizio. Su questo host il servizio `open-yt.service` usa `/var/lib/open-yt` e Caddy espone [Open YT](https://yt.84.8.251.138.nip.io). I file della configurazione sono in `deploy/`.

## Abbinare Safari

1. Apri Open YT in Safari e seleziona **Richiedi accesso**.
2. Autorizza nel terminale del server il codice mostrato. È un codice di abbinamento di Open YT.
3. Lascia aperta la pagina. Si sblocca dopo che il server ha ricevuto l'approvazione.

```sh
sudo -u opc env OPEN_YT_DATA_DIR=/var/lib/open-yt /usr/local/libexec/open-yt/node /open-yt/src/admin.js approve CODICE
```

Per una prova locale usa `node src/admin.js approve CODICE`. L'autorizzazione vale per quel browser. Se aggiungi il sito alla schermata Home, Safari può usare un contenitore separato e richiedere un altro abbinamento.

## Collegare YouTube

Il progetto è per uso personale. I browser abbinati condividono l'account YouTube collegato al server. Cronologia e playlist arrivano da YouTube. Salvataggi e rimozioni sono operazioni esplicite sull'account.

### Accesso con codice Google

1. In Google Cloud abilita YouTube Data API v3, configura il consenso per il tuo account e crea un client OAuth **TV e dispositivi con input limitato**. Se il progetto è esterno e in modalità di test, aggiungi il tuo account agli utenti di test.
2. Da un browser abbinato apri **Account YouTube → Configura il login Google**. Inserisci ID e segreto del tuo client in questo pannello privato. In alternativa sono disponibili `GOOGLE_DEVICE_CLIENT_ID` e `GOOGLE_DEVICE_CLIENT_SECRET` nella configurazione protetta del servizio.
3. Seleziona **Accedi con Google** e autorizza il permesso YouTube sul sito Google con il codice mostrato.

Google gestisce scadenza e revoca delle sessioni. Open YT legge la cronologia tramite la versione TV di YouTube e usa YouTube Data API v3 per modificare le playlist di proprietà dell'account. Le altre playlist della libreria, tra cui Guarda più tardi, sono consultabili. [Flusso Google con codice](https://developers.google.com/identity/protocols/oauth2/limited-input-device) · [YouTube Data API per le playlist](https://developers.google.com/youtube/data/guides/implementation/playlists)

### Sessione YouTube esistente

Da un browser abbinato puoi caricare un file Netscape della tua sessione in **Account YouTube → Collega una sessione YouTube esistente**. Open YT conserva solo cookie validi per YouTube sul server privato. Ti chiede di ricollegarti se YouTube invalida la sessione. [Documentazione yt-dlp](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)

## Verifica su iPhone

Apri un video a schermo intero, poi prova **Solo audio** con due elementi in coda e lascia l'iPhone bloccato durante il passaggio al successivo. Dopo aver collegato YouTube, riproduci un video nuovo e verifica la cronologia nell'app ufficiale. Aggiungi un video a una playlist modificabile da Open YT, controlla il risultato nell'app YouTube e poi prova una modifica da YouTube seguita da **Aggiorna** in Open YT.
