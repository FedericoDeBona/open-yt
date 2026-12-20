# Pubblicazione di NanniTube

Per ogni modifica completata, salvo indicazioni diverse dell’utente, pubblica la stessa versione sia su GitHub nel ramo `main` sia sul sito live.

- Esegui `npm test` e controlla i file da includere nel commit. Escludi credenziali, dati privati e file temporanei.
- Il servizio `open-yt.service` usa direttamente `/open-yt`. Riavvialo quando cambia il codice del server.
- Verifica il commit su GitHub, la risposta di `https://yt.84.8.251.138.nip.io/healthz` e i file modificati serviti dal sito. Segnala se una delle due pubblicazioni resta incompleta.

## Git in `/open-yt`

Esegui Git come `opc` senza impostare `safe.directory` tramite `GIT_CONFIG_*` o `git -c`. Se ricompare l’errore `dubious ownership`, verifica prima il proprietario di `/open-yt` e di `/open-yt/.git`.
