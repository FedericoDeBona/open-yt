# NanniTube

A self-hosted YouTube player for **one Google account** across phones and desktops. Start a video on your computer, pick it up on your phone with **Passa qui**, or switch to audio only. You can browse subscriptions and Music, manage playlists, and keep a playback queue across devices.

The interface is in Italian. This setup guide is in English. See the [Italian user guide](docs/guida.md) for playback controls, keyboard shortcuts, gestures and News.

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

**Keep the data directory private.** It contains the OAuth client, access and refresh tokens, browser sessions, playback state, shortcuts and News preferences. Keep it outside `public/` and exclude it from version control, including when you choose a custom path. Treat backups as credentials.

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

## Optional AI features

You can watch videos and manage playlists without configuring a model. Select **In breve** to see the overview and chapter titles. Open a chapter to read its summary and access two tabs. **Fatti** lists statements identified during summarization and **Minutaggi** lists playback timestamps. Only **Verifica** under an individual statement starts a check against external sources. Results and expandable sources appear under the selected statement. Opening a video does not start a summary. **News** can refresh while the browser is closed, by default at 08:00 and 19:00 in `Europe/Rome`. Choose **Solo a richiesta** in News settings for manual updates.

For a manual **In breve** request on a confirmed public recording, the server first sends a fixed Italian prompt to Ask YouTube using the connected account's TV session. This uses an internal YouTube interface whose availability may change. The server validates the structure and timestamps before displaying the result. A valid YouTube summary and its timestamps need no transcript or separately configured model. If the panel is unavailable or the response is unusable, the existing transcript and model pipeline runs. Ask YouTube can propose up to three statements per topic in the initial response.

For either summary path, if there are candidates, the configured model receives the proposed statements and their chapter titles and summaries in a single request. **Fatti** keeps only claims about public events or measurable data that independent sources could confirm or refute. If selection is unavailable, the summary and timestamps remain usable with an empty list of facts. No web search runs during selection. For a YouTube guide, **Verifica** retrieves the original captions on demand and uses the configured model to match the selected statement to the transcript before searching.

To diagnose manual summaries, use `sudo journalctl -u open-yt.service --grep='In breve '`. Each completed server request logs the first 12 hex characters of the video's SHA-256 ID digest, the YouTube outcome, the guide source, chapter and fact counts, and the final outcome. For a known video, run `printf %s "$VIDEO_ID" | sha256sum | cut -c1-12` to match its log entries. No titles, captions, model responses or credentials are recorded in these entries.

- `youtube=accepted` means YouTube supplied the chapters. `selector` identifies the model that screened facts, while `model` identifies the summary engine when `source=captions`.
- `panel_missing` means the question could not be sent. `ask_error` and `ask_timeout` indicate request failures. `empty_response` means no answer text was available. `rejected` includes the first validation failure in `reason`, such as `duplicate_timestamp` or `missing_facts`.
- `cache=miss` starts a guide, `joined` shares a request in progress and `hit` reuses a completed guide. The last two retain the original YouTube outcome. Reopening a guide already displayed by the browser may require no server request.

**News** accepts a free-form topic of up to 2,000 characters for each tag. The server combines the old search terms and instructions on load. NVIDIA receives the topic, exclusions, public headlines, short excerpts and chapters to plan searches, identify follow-up searches and check for important omissions. News searches the Bluesky public link index for Reddit discussions shared in the last week using up to two public keywords per tag. NVIDIA can use up to ten preview titles to suggest one additional topic to search independently on the web and YouTube. The index covers only public shares. Neither discussions nor shares are used as evidence. Include `escludi Reddit` in a tag to skip this search. When users request repositories and enable international sources, News can search GitHub for public repositories created in the past week. Repository metadata alone cannot substantiate performance claims.

News searches the web and YouTube concurrently. Tags can publish standalone news from recent publisher articles with matching citations. Reading mode lists both types of sources. A separate NVIDIA request groups headlines across tags in the background. It uses titles, short summaries and suggested section names regardless of the summary engine. The server caches the grouping for an unchanged edition. The **Video in primo piano** tag option adds full videos and, for movies and games, trailers. It defaults to on for entertainment tags. News tries Ask YouTube first for each uncached public video, including during scheduled updates. The fixed News question omits user preferences. The server reuses the response across tags in the same refresh and falls back to captions if the response is missing or fails validation. The configured model still compares videos, groups developments and checks exclusions. Generated notes provide approximate timestamps and are kept separate from transcripts and independent sources. News processes two tags concurrently, with up to six simultaneous video reads across tags or four for a single tag. It starts extraction before the last video finishes. Successful per-video extractions stay in memory for up to four hours, scoped to the account, video, tag, filters and model. Every update repeats the searches, eligibility checks and final review. The final comparison groups reports of the same event, retaining links to the original sources. Explicit video-specific disabled-caption responses stop News fallback requests for six hours unless a partial track was found.

Before enabling these features, consider what leaves your server. The selected provider can receive video metadata, transcripts, questions, recent chat context, source excerpts and News preferences. External searches can include keywords and configured locations. Provider usage limits and charges may apply.

For News and manually requested summaries of public videos, if YouTube captions are limited, incomplete or unavailable, the server requests timed subtitles from [FreeTranscriptAPI](https://freetranscriptapi.com/docs), [TranscribeYouTube](https://transcribeyoutube.com/api-docs), [OpenKrill](https://tools.openkrill.app/pricing), [ScriptHaul](https://api.scripthaul.com/) and [Subtext](https://subtextapi.com/api) in order. It stops at the first usable transcript. These anonymous endpoints receive the public video ID or URL and the server IP. They require no account or API key. The server skips videos without usable notes or transcripts and logs aggregate counts by provider and outcome for each tag update. For manual summaries, the server first checks visibility and duration through the YouTube Data API. Private and unlisted videos, live streams and videos with unknown visibility use only native captions.

News and manual summaries share a seven-day Brotli cache for complete public captions. The private `captions/` directory stores timed text, duration and provider. The server evicts the oldest entries to stay within 32 MiB and skips writes that would leave less than 256 MiB free. AI summaries remain in memory.

For an optional final fallback, set `APIFY_TOKEN` in the server’s private `.env` and restart the service. After all anonymous providers fail, the server verifies [Apify Free](https://apify.com/pricing) via `/v2/users/me` and requests timed segments from [OpenKrill](https://apify.com/openkrill/youtube-transcripts) for one public video per run. Each run has a $0.003 ceiling against included credit. The token goes only to Apify via the Authorization header. An unconfirmed or paid plan disables the attempt.

Choose a provider in `.env` or the service environment.

- **NVIDIA** requires `NVIDIA_API_KEY`. The default is `OPEN_YT_AI=nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b`. To switch models use `nvidia:publisher/model` with a model that supports chat completions and JSON output.
- **Codex CLI** uses `OPEN_YT_AI=cli:your-model`. Sign in as the service user and verify with `codex login status`. Set `OPEN_YT_CODEX` if the executable is outside `~/.local/bin/codex`. Streaming requires `codex app-server --stdio`. The default `OPEN_YT_CODEX_EFFORT` is `low`.

The server rereads AI settings from `.env` for each new request. Restart the service after editing its systemd environment file. News can override the default provider in its own settings.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Accesso Google non configurato** | Check the owner email, file permissions and the `web` object in `google-web.json` under the active data directory. |
| `redirect_uri_mismatch` or a failed callback | Compare the browser address, `OPEN_YT_ORIGIN` and registered redirect URI. Use the same hostname throughout. Append `/auth/google/callback` only to the redirect URI. |
| Google asks for consent again | Use **Account → ⚙ → Rinnova accesso a YouTube**. Google [expires refresh tokens after seven days](https://developers.google.com/identity/protocols/oauth2#expiration) for external projects in Testing with the YouTube scope. |
| The library loads but a video fails | Check that the service user can run an up-to-date yt-dlp with EJS. Availability, compatible formats and YouTube server checks can vary by video and host. |
| Summaries are unavailable | Check that the video has usable captions and the selected provider is configured for the service user. |
