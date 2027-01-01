# NanniTube

A self-hosted YouTube player for **one Google account** across phones and desktops. Start a video on your computer, pick it up on your phone with **Passa qui**, or switch to audio only. You can browse subscriptions and Music, manage playlists, and keep a playback queue across devices.

The interface is in Italian. This setup guide is in English. See the [Italian user guide](docs/guida.md) for playback controls, keyboard shortcuts, gestures and video summaries.

![NanniTube desktop Home with a navigation sidebar, search and six illustrated video cards](docs/home.png)
*The screenshot uses a fictional account, channels and videos.*

[Local setup](#local-setup) · [Configuration](#configuration) · [HTTPS deployment](#https-deployment) · [Optional AI features](#optional-ai-features) · [Troubleshooting](#troubleshooting)

## Local setup

You need Git, [Node.js](https://nodejs.org/en/download/) 22 or newer with npm, and a Google Cloud project for sign-in. Install [yt-dlp with EJS](https://github.com/yt-dlp/yt-dlp/wiki/EJS) for fallback search and playback. AI credentials are optional.

### 1. Install and test

Run these commands in a Linux or macOS shell. The tests use simulated accounts and work before you set up Google.

```sh
git clone https://github.com/FedericoDeBona/open-yt.git
cd open-yt
npm ci
npm test
```

There is no frontend build step. To run just one test file during development, use `node --test test/queue.test.js`.

### 2. Prepare local files

```sh
mkdir -p .runtime .data
chmod 700 .data
cp .env.example .env
chmod 600 .env
```

Download the [official yt-dlp executable](https://github.com/yt-dlp/yt-dlp/releases/latest) for your operating system and CPU. For example, use `yt-dlp_linux` for Linux x86-64, `yt-dlp_linux_aarch64` for Linux ARM64 or `yt-dlp_macos` for macOS. Save it as `.runtime/yt-dlp`, then run

```sh
chmod 755 .runtime/yt-dlp
.runtime/yt-dlp --version
```

If you already have a compatible installation, set `OPEN_YT_YTDLP` in `.env` to the absolute path printed by `command -v yt-dlp`. NanniTube passes its own Node executable to yt-dlp and ignores user-level yt-dlp configuration.

### 3. Connect your Google account

1. In [Google Cloud](https://console.cloud.google.com/), select or create a project and enable the [YouTube Data API v3](https://developers.google.com/youtube/data/getting-started).
2. Configure the OAuth consent screen. For an external app in **Testing**, add the Google account you plan to use as a test user. With YouTube permissions, [Google expires refresh tokens after seven days in Testing](https://developers.google.com/identity/protocols/oauth2#expiration). Use **Rinnova accesso a YouTube** in the affected view or under **Account** to authorize the same account again.
3. Create an [OAuth client for a web application](https://developers.google.com/identity/protocols/oauth2/web-server). Add the following **authorized redirect URI** exactly, including the port. You can leave authorized JavaScript origins empty.

   ```text
   http://127.0.0.1:8186/auth/google/callback
   ```

4. Download the client JSON. Save it as `.data/google-web.json` and run `chmod 600 .data/google-web.json`. The app reads `web.client_id` and `web.client_secret` from this file.
5. Edit `.env` and replace `you@example.com` with the verified email of that Google account.

   ```dotenv
   OPEN_YT_OWNER_EMAIL=you@example.com
   ```

NanniTube requests `openid`, `email` and the `https://www.googleapis.com/auth/youtube` scope. If YouTube requires additional consent for posting comments, **Autorizza commenti** also requests [`youtube.force-ssl`](https://developers.google.com/youtube/v3/docs/comments/insert). Subscriptions, notifications, ratings, comments, playlists and history changes affect the connected YouTube account. Comments and replies are public. Clearing watch history applies across devices.

### 4. Start and sign in

```sh
npm start
```

Open [http://127.0.0.1:8186](http://127.0.0.1:8186) on the same computer. Choose **Accedi con Google**, select the authorized account and grant YouTube access. Try searching for a video or pasting a YouTube link.

To check the server from another terminal, run `curl -fsS http://127.0.0.1:8186/healthz`. A response of `{"ok":true}` confirms that the server is listening. Sign-in and playback have their own checks.

## Configuration

Copy [`.env.example`](.env.example) for a new installation. Process environment variables take precedence over `.env`. Restart the server after changing the settings below.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPEN_YT_OWNER_EMAIL` | Required for login | Only this verified Google email can sign in. |
| `PORT` | `8186` | HTTP port on `127.0.0.1`. |
| `OPEN_YT_ORIGIN` | `http://127.0.0.1:<PORT>` | Browser-facing origin, including the scheme and any nonstandard port. |
| `OPEN_YT_DATA_DIR` | `.data/` | Private, writable directory containing the OAuth client and account state. |
| `OPEN_YT_YTDLP` | `.runtime/yt-dlp` | Path to the yt-dlp executable. |

**Keep the data directory private.** It contains the OAuth client, access and refresh tokens, browser sessions, playback state and shortcuts. Keep it outside `public/` and exclude it from version control, including when you choose a custom path. Treat backups as credentials.

The first successful sign-in pins the Google account ID in `owner.json`. Changing the email alone cannot transfer ownership. For a different account, use a separate data directory with its own client JSON. Signing out ends the current browser session. Other devices stay signed in.

## HTTPS deployment

To use NanniTube from a phone or another computer, put a reverse proxy on the same host. Node listens on loopback. Serve the app at the root of a dedicated hostname and proxy all paths, including media requests and the OAuth callback.

For example, with `video.example.com` replaced by your own domain, set `OPEN_YT_ORIGIN=https://video.example.com` and register `https://video.example.com/auth/google/callback` with the Google OAuth client. Open the same HTTPS address on each device.

<details>
<summary>Linux example with systemd and Caddy</summary>

The [systemd unit](deploy/open-yt.service) assumes a checkout in `/opt/open-yt` with dependencies installed, a dedicated `open-yt` user and group, Node 22+ at `/usr/bin/node`, and yt-dlp at `/usr/local/bin/yt-dlp`. Adjust the unit if your paths differ. Check the Node version using the exact path in `ExecStart`.

1. Create the service account if needed. From the project root, install the downloaded Google web client for that user.

   ```sh
   sudo useradd --system --user-group --home-dir /var/lib/open-yt --shell /usr/sbin/nologin open-yt
   sudo install -d -o open-yt -g open-yt -m 700 /var/lib/open-yt
   sudo install -o open-yt -g open-yt -m 600 .data/google-web.json /var/lib/open-yt/google-web.json
   ```

2. Create `/etc/open-yt.env` as a root-owned file with mode `600`. Set the owner email and HTTPS origin. The unit sets `OPEN_YT_DATA_DIR=/var/lib/open-yt`. Use a single source for each setting to avoid surprises when updating the checkout.

   ```dotenv
   OPEN_YT_OWNER_EMAIL=you@example.com
   OPEN_YT_ORIGIN=https://video.example.com
   ```

3. Install and start the service.

   ```sh
   sudo install -m 644 deploy/open-yt.service /etc/systemd/system/open-yt.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now open-yt.service
   curl -fsS http://127.0.0.1:8186/healthz
   ```

4. Point your DNS record at the server. Add the [example site block](deploy/Caddyfile.open-yt) to your Caddyfile with your hostname. Make ports 80 and 443 reachable, reload Caddy and check `https://video.example.com/healthz` before signing in.

For updates, run `git pull --ff-only`, `npm ci` and `npm test` from the checkout, then `sudo systemctl restart open-yt.service`. Keep the private data directory across upgrades.

</details>

## Offline playback

Choose **Scarica** on the player, or long press or right-click an item and choose **Scarica**. Select **Solo audio** or one of the available video resolutions up to 1080p. Audio and video download together. A single progress bar shows total bytes, speed and estimated time remaining. You can close the dialog and check progress or cancel in **Account → Download**. On desktop, **Download** is also in the sidebar.

To save an album or playlist, choose the download icon on its page or **Scarica album** / **Scarica playlist** in its menu. Select **Scarica tutto** to download the audio of all available tracks in order, including pages beyond the first 100 entries. Repeated tracks use one local file. A mix saves the selection available at that time. Run the command again to pick up later playlist changes.

In **Download**, expand a collection to play it in order, start at a track or remove the collection. Previously downloaded files and tracks shared with another collection survive removal. If a batch stops, **Completa** retries the missing files while keeping finished tracks.

Covers are stored locally alongside the downloaded media. When you reopen the app online it also fills in missing covers for earlier downloads. Artwork is optional and removed with its file. The offline audio player has speed and repeat controls, with ten-second jumps for individual downloads and previous/next controls for collections.

On a connection loss, downloads wait and retry automatically. If the browser suspends or closes the app, reopen it with the same account and browser profile to continue. The browser may stop transferring in the background. Each track resumes from its last committed 1 MiB block. Finished tracks are reused. If the source has changed or cannot serve a verified range, only the affected track restarts from zero. **Annulla** discards the current partial file. Completed files remain available.

Open the app once online to sign in and cache the app shell. On later launches without a connection, the same browser profile or installed app goes straight to **Download**. If the last item is available locally, its paused mini-player returns with its saved position and, where available, its place in a downloaded playlist. Use **Torna online** to return to the full app.

Even online, playback uses completed local tracks first, including from Home and the queue. If only audio was downloaded, opening the video online can still stream the picture. The library, comments and other online features may use the network. Playback history is queued locally after four seconds of playback and sent with a valid session when connectivity returns or the next time you open the app. Music keeps its resume point on the device. **Torna online** reopens the full app.

Downloads require HTTPS or localhost, module service workers, IndexedDB and Web Locks. The service worker caches the public app shell. Only explicitly downloaded tracks are stored in IndexedDB, in 1 MiB chunks. For offline transfers the server reads up to three 1 MiB ranges per track concurrently, verifies each range and sends them in order without keeping a media library. API responses and login redirects stay out of the service worker cache. A file without a verifiable length cannot be downloaded.

Anyone with access to the browser profile can use the offline collection. Signing out through **Esci da questo browser** deletes local downloads and pending history. Clearing site data or running low on storage can also remove files.

## Optional AI features

You can watch videos and manage playlists without configuring a model. Select **In breve** to see the overview and chapter titles. Open a chapter to read its summary and access two tabs. **Fatti** lists statements identified during summarization and **Minutaggi** lists playback timestamps. Only **Verifica** under an individual statement starts a check against external sources. Results and expandable sources appear under the selected statement. Opening a video does not start a summary.

For a manual **In breve** request on a confirmed public recording, the server first sends a fixed Italian prompt to Ask YouTube using the connected account's TV session. This uses an internal YouTube interface whose availability may change. The server validates the structure and timestamps before displaying the result. A valid YouTube summary and its timestamps need no transcript or separately configured model. If the panel is unavailable or the response is unusable, the existing transcript and model pipeline runs. Ask YouTube can propose up to three statements per topic in the initial response.

For either summary path, if there are candidates, the configured model receives the proposed statements and their chapter titles and summaries in a single request. **Fatti** keeps only claims about public events or measurable data that independent sources could confirm or refute. If selection is unavailable, the summary and timestamps remain usable with an empty list of facts. No web search runs during selection. For a YouTube guide, **Verifica** retrieves the original captions on demand and uses the configured model to match the selected statement to the transcript before searching.

To diagnose manual summaries, use `sudo journalctl -u open-yt.service --grep='In breve '`. Each completed server request logs the first 12 hex characters of the video's SHA-256 ID digest, the YouTube outcome, the guide source, chapter and fact counts, and the final outcome. For a known video, run `printf %s "$VIDEO_ID" | sha256sum | cut -c1-12` to match its log entries. No titles, captions, model responses or credentials are recorded in these entries.

- `youtube=accepted` means YouTube supplied the chapters. `selector` identifies the model that screened facts, while `model` identifies the summary engine when `source=captions`.
- `panel_missing` means the question could not be sent. `ask_error` and `ask_timeout` indicate request failures. `empty_response` means no answer text was available. `rejected` includes the first validation failure in `reason`, such as `duplicate_timestamp` or `missing_facts`.
- `cache=miss` starts a guide, `joined` shares a request in progress and `hit` reuses a completed guide. The last two retain the original YouTube outcome. Reopening a guide already displayed by the browser may require no server request.

Before enabling these features, consider what leaves your server. The selected provider can receive video metadata, transcripts, questions, recent chat context and source excerpts. External searches can include keywords from the video. Provider usage limits and charges may apply.

For manually requested summaries of public videos, if YouTube captions are limited, incomplete or unavailable, the server requests timed subtitles from [FreeTranscriptAPI](https://freetranscriptapi.com/docs), [TranscribeYouTube](https://transcribeyoutube.com/api-docs), [OpenKrill](https://tools.openkrill.app/pricing), [ScriptHaul](https://api.scripthaul.com/) and [Subtext](https://subtextapi.com/api) in order. It stops at the first usable transcript. These anonymous endpoints receive the public video ID or URL and the server IP. They require no account or API key. For manual summaries, the server first checks visibility and duration through the YouTube Data API. Private and unlisted videos, live streams and videos with unknown visibility use only native captions.

Manual summaries use a seven-day Brotli cache for public captions. The private `captions/` directory stores timed text, duration and provider. The server evicts the oldest entries to stay within 32 MiB and skips writes that would leave less than 256 MiB free. AI summaries remain in memory.

For an optional final fallback, set `APIFY_TOKEN` in the server’s private `.env` and restart the service. After all anonymous providers fail, the server verifies [Apify Free](https://apify.com/pricing) via `/v2/users/me` and requests timed segments from [OpenKrill](https://apify.com/openkrill/youtube-transcripts) for one public video per run. Each run has a $0.003 ceiling against included credit. The token goes only to Apify via the Authorization header. An unconfirmed or paid plan disables the attempt.

Choose a provider in `.env` or the service environment.

- **NVIDIA** requires `NVIDIA_API_KEY`. The default is `OPEN_YT_AI=nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b`. To switch models use `nvidia:publisher/model` with a model that supports chat completions and JSON output.
- **Codex CLI** uses `OPEN_YT_AI=cli:your-model`. Sign in as the service user and verify with `codex login status`. Set `OPEN_YT_CODEX` if the executable is outside `~/.local/bin/codex`. Streaming requires `codex app-server --stdio`. The default `OPEN_YT_CODEX_EFFORT` is `low`.

The server rereads AI settings from `.env` for each new request. Restart the service after editing its systemd environment file.

### News

Open **News → + Fonti** to follow whole YouTube channels, their Shorts, or individual public playlists and podcasts. Search for channels by name, handle or link, or choose **Per tema** for suggestions. **Playlist e podcast** accepts titles, YouTube links and channel handles. **Shorts** finds a channel’s public Shorts collection by name, handle or channel link. A channel URL ending in `/shorts` selects that collection directly. Choose **Scegli serie** beside a channel to follow only **Shorts** or combine them with playlists and podcasts. **Segui solo queste** replaces that whole channel in News once every selected series has loaded. **Modifica serie** changes the selection later. This does not change YouTube subscriptions.

Editorial playlist scans check all pages because episodes may be in any order. For Shorts, News checks YouTube’s public channel-specific Shorts collection and verifies the uploader. It stops after an older page once all retained videos have been accounted for. The original video publication time determines freshness. A video supplied by several sources is analysed once and stays available while another selected source still supplies it. The reader shows the series in **Fonti e verifiche** and uses the actual uploader for comparisons.

While the account is connected, the server checks each source on a staggered 45–75 minute schedule, even with the browser closed. The News screen reads the current edition automatically and shows the latest successful source check or an update in progress. Opening the screen or pulling down cannot force a scan. The server follows the uploads playlist through successive pages, including Shorts and completed broadcasts. Adding a source or migrating the previous edition queues every missing public upload from the past 48 hours. If that first window is empty, the service retrieves the latest public release once, including for previously empty channels. It keeps the original publication date and expires after 48 hours from recovery. Refreshing or restarting does not renew it. Later scans overlap that window and cover gaps since the last successful scan. A failed page leaves the last successful timestamp unchanged.

Adding a source enables automatic analysis using Ask YouTube, the configured model and the public caption services described above, including the optional Apify fallback. News caches its transcripts in compressed RAM. This can consume API quota and provider credit. The model extracts timestamped passages and proposes facts to check. Searches use keywords and dated articles within seven days of publication. A verdict applies only to the displayed claim. The model groups the notes by story, then writes standalone headlines and summaries with topical labels. **Tutte** lists every visible story in order. The top tabs include **AI News** for AI releases, tools and research, plus specific labels for international events such as **Iran**, **ONU** and **Russia/Ucraina**. The other countries share regional filters and keep their precise topics for exclusions. **Mondo** covers remaining international stories. **Altro** lists only categories that do not fit, with their story counts. Cards identify the contributing channel or show how many channels covered the event. Headlines scroll in a single column with short previews on desktop. The model indexes saved and new articles by headline and summary, independently of their channel. Open a headline to read the summary and expand individual AI-generated answers. **Fonti e verifiche** shows the original contributions, timestamps and claim checks.

Before correcting a draft, the editor identifies which passages actually discuss each checked claim without seeing the verdict. The correction step only receives the relevant findings for those passages. A second review checks each proposed substitution in context. A failed review can retry with updated evidence while unrelated articles remain available.

The reading copy is edited separately from event matching, update history and the source drawer. The editor uses the current passage up to the next timestamp or chapter boundary. It can recheck public captions for existing articles without a paid fallback. Answers require an excerpt and a review of what they add to the headline, opening and earlier answers. A first pass looks for an answer in the edited text before seeing the proposed response. A separate review checks paraphrases and embedded excerpts against that text, preserving details such as dates introduced by the question. An article can have no questions if the opening covers the available information. Editorial revisions preserve the event’s original expiry and read status.

Research records image URLs from cited publishers. The server also matches press photographs by headline and publication date and searches the Italian and English Wikipedia APIs for contextual photographs from Wikimedia Commons. A separate NVIDIA pass evaluates page titles and filenames against each story. It selects only from discovered URLs and cannot inspect the image pixels. An encyclopedic image must depict someone or something mentioned in the story. The reader links to the picture and labels contextual images separately from evidence. Only videos from the selected channels supply stories.

Cards show text while waiting for a picture and when loading fails. Where no suitable external image is available, the browser shares YouTube preview sheets among passages from the same video. It checks the passage boundary and rejects blank frames. The server keeps signed sheet URLs in compressed memory only and serves sheets for visible stories. A higher-resolution frame can be requested for the open reader or when a preview is unavailable. These seeks skip playback history and respect the browser’s data saver. A video thumbnail is eligible only for a single-topic source.

During scrolling, News keeps checking for updates and applies the latest edition when movement stops. Cards and pictures are reused across revisions. The reader keeps the visible story in place or anchors a neighbouring story if the current one expires or moves to the top. On a phone, tap the **News** heading to return to the top.

After the reader closes, read stories move to **Già lette** at the bottom of the current list, including categories and **Salvate**. They keep their titles, attribution and bookmarks in compact rows. Pictures load when the article reopens. New developments and **Segna come da leggere** restore the full card among unread stories. Each group preserves the original list order.

**Salvate** and reading history use local browser storage. The browser retains up to 80 bookmarked articles with their references and 500 reading records to highlight changes. Saved copies remain accessible after a story leaves the feed. The live timeline is separate.

**News → Temi esclusi** hides matching stories across all channels. Sport, Clima, Sponsor and Pubblicità are initially excluded. Add a custom topic or choose a suggested section or subtopic. The server matches the saved filters against the article index, labels and headline, with text matching for unindexed passages. Preferences stay on the server. Filtering leaves the underlying video and its other stories available. Removing a filter restores matching stories that are still in the archive.

Expand a channel’s description under **Fonti** or **Fonti e verifiche** to see its editorial focus and references. Profiles are curated for eleven YouTube channel IDs. All channels, including those without a profile, participate in comparisons. The profiles are kept out of the model input and never set a source’s credibility or political position on a story.

Discovery can run during analysis. Two workers alternate between sources and publish batches while the remaining videos wait in a deduplicated queue. Completed analyses are reused. The editor saves each draft batch before reviewing possible duplicates. An interruption leaves completed events readable. Pending notes and unfinished drafts resume from the compressed checkpoint on the next eligible timer tick, even without new uploads. Raw chapter headings stay out of the feed during recovery. The editor matches new passages against open events across batches, then rewrites changed stories with their existing identities and all contributing references. A verified connection can also merge previously separate headlines. The number of channels, videos, passages and candidate pairs has no fixed cutoff.

Events last 48 hours from publication. A video first analysed after its window closed gets 48 hours from recovery, keeping its actual publication date. A significant development renews the event and its history for another 48 hours from the development. Only these developments bring a story back to the top of **Tutte**. Refreshes, repeats and disagreements leave the deadline unchanged.

The AI examines reports from different recordings of the same event in batches. Reports attributed to the same agency are excluded from pair comparisons. A development requires a concrete change supported by words in the later report. A second pass sees the reports without the first decision. Both passes must agree. A final review reads all the reports for the event together without channel names or video dates. Only a connected sequence of distinct changes with literal evidence for each state can affect priority or expiry. **Antefatti** separates historical context from the current story. **Sviluppi** shows the passages in reverse order and labels dates as source publication dates. **Versioni discordanti** flags incompatible factual accounts of the same event. **Letture diverse** shows contrasting assessments, which may come from people quoted in the reports. Both comparisons require distinct channels and matching excerpts from both passages in each review. A common named source rules out an independent disagreement, but later releases from that source may still update an event. The reader marks shared wire attributions and distinguishes declared first-hand reporting from unknown provenance. A second pass checks literal attributions against the text near the timestamp and associates them only with the supported sentences. Named sources are distinguished from news agencies. First-hand reporting requires captions. Channel names can match an explicitly cited wire within the same event. Distinct outlets alone do not establish independent confirmation. The reader shows extracted AI summaries with timestamps. Checks apply only to the claims shown. Disproved notes are excluded from comparisons. Removing a channel or hiding a story hides affected links.

After publishing headlines, the server prepares up to three optional explanations per visible story. The configured AI provider receives the story, its notes, relevant timed caption excerpts and supporting excerpts from fact checks. For newly scanned public recordings summarized by Ask YouTube, this step may also request native YouTube captions. Archived stories use available local material. The server requires matching source text and a second model review before displaying an answer. These checks do not guarantee accuracy. Opening a question reads the saved answer without making a model request.

News stores source selections, exclusions, scan schedules, pending work, active analyses, events, citations and comparisons in a compressed snapshot. The in-memory snapshot and caption cache share a 1 GiB budget. Working data is expanded while in use. The private file `briefing.deflate` survives restarts. On migration, the server verifies the compressed copy before retiring `briefing.json`. The 500 MB disk budget includes the old and temporary files during atomic replacement. If a replacement cannot fit, the previous checkpoint remains readable, the interface reports unsaved changes and the server retries on the next save. A restart during that interval can lose unsaved changes. Removing a source stops its scans and removes its exclusive contributions.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Accesso Google non configurato** | Check the owner email, file permissions and the `web` object in `google-web.json` under the active data directory. |
| `redirect_uri_mismatch` or a failed callback | Compare the browser address, `OPEN_YT_ORIGIN` and registered redirect URI. Use the same hostname throughout. Append `/auth/google/callback` only to the redirect URI. |
| Google asks for consent again | Use **Account → ⚙ → Rinnova accesso a YouTube**. Google [expires refresh tokens after seven days](https://developers.google.com/identity/protocols/oauth2#expiration) for external projects in Testing with the YouTube scope. |
| The library loads but a video fails | Check that the service user can run an up-to-date yt-dlp with EJS. Availability, compatible formats and YouTube server checks can vary by video and host. |
| Summaries are unavailable | Check that the video has usable captions and the selected provider is configured for the service user. |
