import { spawn } from "node:child_process";
export class TranscriptionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const failure = (status, code, message) =>
  new TranscriptionError(status, code, message);
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
export async function readAudio(req) {
  const mime = (req.headers["content-type"] || "").split(";")[0].trim();
  if (
    ![
      "audio/webm",
      "audio/mp4",
      "audio/ogg",
      "audio/wav",
      "audio/x-wav",
      "audio/mpeg",
    ].includes(mime)
  )
    throw failure(415, "UNSUPPORTED_AUDIO", "Use a supported audio recording.");
  if (Number(req.headers["content-length"] || 0) > MAX_AUDIO_BYTES)
    throw failure(413, "AUDIO_TOO_LARGE", "Recording exceeds 8 MiB.");
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_AUDIO_BYTES)
      throw failure(413, "AUDIO_TOO_LARGE", "Recording exceeds 8 MiB.");
    chunks.push(chunk);
  }
  if (!length) throw failure(400, "EMPTY_AUDIO", "No audio was received.");
  return Buffer.concat(chunks);
}
// Decode at most 61 seconds to bounded PCM in memory. No audio files are written.
export async function normalizeAudio(audio, signal) {
  const pcm = await new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "pipe",
        "-i",
        "pipe:0",
        "-t",
        "61",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      error ? reject(error) : resolve(value);
    };
    const abort = () => {
      child.kill("SIGKILL");
      finish(failure(499, "CANCELLED", "Transcription cancelled."));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        failure(422, "INVALID_AUDIO", "Unable to process this recording."),
      );
    }, 15000);
    child.on("error", () =>
      finish(
        failure(
          503,
          "AUDIO_PROCESSOR_UNAVAILABLE",
          "Audio processing is unavailable. Please type your question.",
        ),
      ),
    );
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2000000) {
        child.kill("SIGKILL");
        finish(failure(413, "AUDIO_TOO_LONG", "Record up to 60 seconds."));
      } else chunks.push(chunk);
    });
    child.on("close", (code) =>
      code === 0
        ? finish(null, Buffer.concat(chunks))
        : finish(
            failure(
              422,
              "INVALID_AUDIO",
              "This recording could not be decoded.",
            ),
          ),
    );
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    child.stdin.end(audio);
  });
  const duration = pcm.length / 32000;
  if (duration < 0.1)
    throw failure(400, "EMPTY_AUDIO", "No usable audio was received.");
  if (duration > 60.25)
    throw failure(413, "AUDIO_TOO_LONG", "Record up to 60 seconds.");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return { wav: Buffer.concat([header, pcm]), duration };
}
export async function transcribeAudio({
  wav,
  language,
  apiKey,
  signal,
  fetchImpl = fetch,
}) {
  const body = new FormData();
  body.append("file", new Blob([wav], { type: "audio/wav" }), "recording.wav");
  body.append("model", "gpt-transcribe");
  body.append("languages[]", language);
  let response;
  try {
    response = await fetchImpl(
      "https://api.openai.com/v1/audio/transcriptions",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
      },
    );
  } catch {
    throw failure(
      503,
      "TRANSCRIPTION_UNAVAILABLE",
      "Transcription could not connect. Please try again or type your question.",
    );
  }
  if (!response.ok)
    throw failure(
      response.status === 429 ? 429 : 502,
      "TRANSCRIPTION_UNAVAILABLE",
      "Transcription is temporarily unavailable. Please try again later.",
    );
  const result = await response.json().catch(() => null);
  if (typeof result?.text !== "string" || !result.text.trim())
    throw failure(
      422,
      "NO_SPEECH",
      "No speech was recognized. Please try again.",
    );
  if (result.text.length > 2000)
    throw failure(
      422,
      "TRANSCRIPT_TOO_LONG",
      "Please record a shorter question.",
    );
  return { text: result.text.trim() };
}
