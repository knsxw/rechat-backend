# OpenAI voice transcription

When configured, REChat records microphone audio in the browser and uploads it after **Stop recording**. The backend validates and decodes it with FFmpeg, then calls OpenAI's `/v1/audio/transcriptions` endpoint using `gpt-transcribe`. Thai (`th`) and English (`en`) are supported as language hints. Users review/edit the returned text before inserting it into the composer; sending the question is a separate action.

## Enable on the VM

Create an API key in your OpenAI project with billing/credit available. Enter it directly on the VM, not in chat, source code, a Dockerfile, or Git:

```sh
ssh -i ~/.ssh/id_ed25519 root@157.85.96.71
cd /srv/sites/rechat/rechat-backend
nano .env
```

Add the following, replacing the placeholder privately:

```env
OPENAI_API_KEY=YOUR_PRIVATE_API_KEY
TRANSCRIPTION_DAILY_SECONDS=3600
```

Then apply the environment change:

```sh
chmod 600 .env
docker compose -f compose.vm.yaml up -d --force-recreate backend
curl -fsS https://rechat.ksx.app/api/transcriptions/config
```

The response should contain `enabled: true` and `provider: "openai"`. This verifies configuration, not provider credentials, billing, or connectivity. Refresh the website and test a short recording in each language to verify the provider. Do not share expanded `docker compose config` output after adding the key; use `config --quiet` when validating configuration.

Without a key, the frontend retains browser speech recognition and labels it **Browser transcription**. Removing/emptying the key and recreating the backend disables OpenAI; refresh the frontend afterward. This does not affect saved chats/accounts.

## Local development

Install FFmpeg (`brew install ffmpeg` on macOS, or your OS package manager). Docker includes it automatically. Add the key to the backend `.env` and restart `npm run dev` or `npm start`. The frontend never receives the API key.

## API

- `GET /api/transcriptions/config`: public availability metadata: `enabled`, `provider`, `model`, `maxSeconds`. Never exposes credentials.
- `POST /api/transcriptions?language=en` or `?language=th`: public, rate-limited transcription. Send **raw audio bytes**, not JSON or multipart, with the audio `Content-Type` and `X-Rechat-Request: 1`. The existing allowed-origin checks still apply.
- Supported MIME types: `audio/webm`, `audio/mp4`, `audio/ogg`, `audio/wav`, `audio/x-wav`, `audio/mpeg`. Codec parameters are accepted.
- Success: `{ "text": "recognized words" }`.
- Errors use the existing `{ "error": { "code", "message", "requestId" } }` format. Relevant statuses: 400 empty audio/language, 403 origin, 413 size/duration, 415 MIME, 422 invalid audio/no speech, 429 limits, 502 provider failure, 503 not configured/unavailable.

## Limits and privacy

- Recording stops at 60 seconds. The server checks decoded duration with a 0.25-second encoder margin.
- Upload limit: 8 MiB. The server decodes bounded 16 kHz mono PCM and sends WAV to OpenAI. It decodes at most 61 seconds; recordings over the limit are rejected rather than silently truncated and transcribed.
- At most two concurrent transcription requests per backend process. Ten requests per 10 minutes per client IP, in addition to the general API rate limit.
- `TRANSCRIPTION_DAILY_SECONDS` defaults to 3,600 seconds per installation per UTC day. Set 0 to block provider calls. Decoded duration is rounded up to whole seconds and reserved in SQLite before calling OpenAI, so the cap survives restarts. Failed/cancelled provider requests still count conservatively. This limits submitted duration, not exact billing dollars.
- Audio stays in browser/server memory; REChat does not write recordings to files or chat history. Audio is sent to OpenAI, whose data-handling policies apply. A transcript becomes saved chat content only when the user sends it while signed in.
- Closing the dialog or hiding the tab stops recording and cancels pending uploads. Cancellation attempts to stop provider processing, but cannot guarantee reversal of usage already processed.
- Audio conversion times out after 15 seconds; the provider request after 45 seconds. The frontend waits up to 75 seconds for upload/processing and preserves existing typed input on errors.

## Verification

Backend tests decode generated audio and mock OpenAI to verify request construction, duration/usage limits, and safe errors. Browser tests mock microphone recording/API responses to verify selected language, transcript review, and cancellation. These tests do not establish real speech accuracy or API billing access. Test real Thai/English speech after configuring the key.

Reference: [OpenAI file transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text).
