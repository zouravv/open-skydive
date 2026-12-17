const { whisperLanguage } = require("./languages");
const { translate } = require("./i18n");
// The only configurable part of a local endpoint is its TCP port. Never follow
// redirects, send API credentials or route local requests through a hosted fallback.
const ports = { studio: 8080, whisper: 8178, minicpm: 9060, ollama: 11434 };
// The installer includes its own speech engine. Without it, or when someone
// sets a port, use the whisper-server they run themselves.
let bundledVoice = null;
function useBundledVoice(engine, env = process.env) {
  bundledVoice = env.OPEN_SKYDIVE_WHISPER_PORT ? null : engine;
  return bundledVoice;
}
const hasBundledVoice = () => !!bundledVoice;
function endpoint(name, env = process.env) {
  if (name === "whisper" && bundledVoice?.url) return bundledVoice.url;
  if (!Object.hasOwn(ports, name)) throw Error("Unknown local service.");
  const port =
    env["OPEN_SKYDIVE_" + name.toUpperCase() + "_PORT"] || String(ports[name]);
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    throw Error("Invalid local port for " + name + ".");
  return "http://127.0.0.1:" + port;
}
class WhisperUnavailable extends Error {
  constructor(
    text = "The service at {url} did not report ready. Check the whisper-server port and model.",
  ) {
    super(translate("en", text, { url: endpoint("whisper") }));
    this.text = text;
  }
}
const probeTimeout = 3000;
async function get(service, path, request = fetch, signal, data) {
  const url = endpoint(service) + path;
  const res = await request(url, {
    ...(data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {}),
    redirect: "error",
    signal: AbortSignal.any([
      AbortSignal.timeout(probeTimeout),
      ...(signal ? [signal] : []),
    ]),
  });
  if (!res.ok) {
    if (service === "whisper") throw new WhisperUnavailable();
    throw Error(service + " returned " + res.status);
  }
  return res.json();
}
function localModel(model) {
  return (
    typeof model === "string" &&
    /^[\w][\w.:/-]{0,159}$/.test(model) &&
    !/(?:^|[-:/.])cloud(?:$|[:/.-])/i.test(model)
  );
}
function studioId(id) {
  return (
    typeof id === "string" &&
    /^[\p{L}\p{N}][\p{L}\p{N} ._+:()/-]{0,159}$/u.test(id)
  );
}
async function studioModel(request = fetch, signal) {
  const fail =
    "Load a vision model in MonstarX Studio and check its local API on " +
    endpoint("studio") +
    ".";
  const data = await get("studio", "/v1/models", request, signal).catch(() => {
    throw Error(fail);
  });
  const entry = Array.isArray(data?.data) ? data.data[0] : null;
  if (entry?.owned_by !== "monstarx-studio" || !studioId(entry.id))
    throw Error(fail);
  if (entry.capabilities?.vision === false)
    throw Error(
      "This Studio model can’t see the screen. For Qwen4, choose 10 GB Memory Saver or turn it off.",
    );
  return entry.id;
}
async function verifyOllama(model, request = fetch, signal) {
  if (!localModel(model))
    throw Error("Choose a locally installed Ollama model.");
  const info = await get("ollama", "/api/show", request, signal, {
    model,
  }).catch(() => {
    throw Error(
      "Start Ollama and install " + model + " before sending a screenshot.",
    );
  });
  if (info?.remote_host || info?.remote_model)
    throw Error("Ollama cloud models are disabled in local mode.");
  if (
    !Array.isArray(info?.capabilities) ||
    !info.capabilities.includes("vision")
  )
    throw Error("Choose an installed Ollama model with vision support.");
}
async function ready(name, request = fetch, signal) {
  if (name === "whisper" && bundledVoice)
    await bundledVoice.ensure().catch(() => {
      throw new WhisperUnavailable(
        "Voice couldn’t start. Quit and reopen the app, or type your command.",
      );
    });
  const health = await get(name, "/health", request, signal).catch((error) => {
    if (name !== "whisper") return null;
    signal?.throwIfAborted();
    if (error instanceof WhisperUnavailable) throw error;
    if (error instanceof SyntaxError) throw new WhisperUnavailable();
    throw new WhisperUnavailable(
      error.name === "TimeoutError"
        ? "whisper-server at {url} timed out. Wait for the model to load, then refresh."
        : "Cannot reach whisper-server at {url}. Start it on this computer. You can still type.",
    );
  });
  if (name === "whisper") {
    if (health?.status !== "ok") throw new WhisperUnavailable();
    return;
  }
  if (
    health?.status !== "ok" ||
    (name === "minicpm" &&
      (health.engine !== "comni" || health.opensky_local !== true))
  ) {
    throw Error(
      "Start Studio’s loopback-only MiniCPM server on " +
        endpoint(name) +
        " first. See the local setup guide.",
    );
  }
}
// Only probe metadata when someone asks for a local recommendation. Listing
// tags alone cannot tell us whether a model is installed and vision-capable.
async function localSetup(request = fetch) {
  const [ollama, studio, speech] = await Promise.all([
    discover("ollama", request, false),
    discover("studio", request, false),
    whisperReady(request),
  ]);
  const preferred = ["qwen3-vl:2b-instruct", "qwen3-vl:4b-instruct"];
  const tags = [
    ...new Set([
      ...preferred.filter((id) => ollama.models.includes(id)),
      ...ollama.models,
    ]),
  ];
  // Keep the original concurrency and time budget across all batches.
  const deadline = AbortSignal.timeout(probeTimeout);
  const batchSize = 4;
  let model;
  for (let i = 0; i < tags.length && !deadline.aborted; i += batchSize) {
    const batch = tags.slice(i, i + batchSize);
    const checked = await Promise.allSettled(
      batch.map((id) => verifyOllama(id, request, deadline)),
    );
    model = batch.find((_, i) => checked[i].status === "fulfilled");
    if (model) break;
  }
  return {
    speech,
    ollama: model || "",
    studio: studio.models[0] || "",
  };
}
function whisperReady(request) {
  return ready("whisper", request).then(
    () => true,
    () => false,
  );
}
async function discover(provider, request = fetch, checkSpeech = true) {
  if (!["ollama", "studio", "minicpm"].includes(provider))
    throw Error("Unknown local provider.");
  const speech = provider !== "minicpm" && checkSpeech && whisperReady(request);
  const result = { models: [], error: "" };
  try {
    if (provider === "studio") result.models = [await studioModel(request)];
    else if (provider === "ollama") {
      const list = await get("ollama", "/api/tags", request);
      const models = Array.isArray(list?.models) ? list.models : [];
      result.models = models
        .filter(
          (m) =>
            m &&
            typeof m === "object" &&
            localModel(m.name) &&
            !m.remote_host &&
            !m.remote_model,
        )
        .map((m) => m.name);
      if (!result.models.length)
        result.error = "Install a local vision model in Ollama.";
    } else await ready("minicpm", request);
  } catch (e) {
    result.error =
      provider === "ollama"
        ? "Start Ollama to list installed models."
        : e.message;
  }
  return {
    ...result,
    speech: provider === "minicpm" ? !result.error : await speech,
  };
}
// Short utterances in these scripts are prone to homophones and romanization.
// Use nouns only. An echoed hint must never be an executable command.
const vocabulary = {
  en: "Spoken requests for a computer. Chrome, YouTube, tabs, zoom, windows, buttons.",
  ar: "الحاسوب، الآلة الحاسبة، المتصفح، البريد، الإعدادات، التقويم.",
  hi: "डेस्कटॉप, कैलकुलेटर, ब्राउज़र, ईमेल, सेटिंग्स, कैलेंडर।",
  ja: "デスクトップ、電卓、ブラウザ、メール、設定、カレンダー。",
  ko: "데스크톱, 계산기, 브라우저, 메일, 설정, 달력.",
};
// A request that hit its own deadline, not a turn the person cancelled.
// The message reports the limit, so it can't drift from the timer.
function timeoutError(error, signal, ms, text, tr) {
  if (error?.name !== "TimeoutError" || signal?.aborted) return error;
  const values = { seconds: ms / 1000 };
  return Error(tr ? tr(text, values) : translate("en", text, values), {
    cause: error,
  });
}
const whisperTimeout = 30000;
// A narrow window makes short commands three times faster. Longer sentences
// can repeat themselves in it, so they keep the full one.
function audioContext(bytes) {
  const seconds = bytes / 32000; // 16 kHz, 16-bit mono
  return seconds <= 3 ? 512 : 0;
}
async function transcribe(wav, request, signal, language, tr, partial = false) {
  const token = whisperLanguage(language);
  if (!token)
    throw Error(
      "Whisper has no speech model for this language. Type a command or choose another connection.",
    );
  const form = new FormData();
  form.append(
    "file",
    new Blob([Buffer.from(wav.split(",")[1], "base64")], { type: "audio/wav" }),
    "command.wav",
  );
  form.append("response_format", "json");
  form.append("temperature", "0");
  form.append("language", token);
  form.append("translate", "false");
  // Words shown while speaking only need to be quick.
  const context = partial ? 512 : audioContext(form.get("file").size);
  if (bundledVoice && context) form.append("audio_ctx", String(context));
  const hint = vocabulary[token];
  if (hint) form.append("prompt", hint);
  const requestSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(whisperTimeout),
  ]);
  const timeout = (error) =>
    timeoutError(
      error,
      signal,
      whisperTimeout,
      "Local Whisper took more than {seconds} seconds. Try a shorter command or a smaller Whisper model.",
      tr,
    );
  const send = () =>
    request(endpoint("whisper") + "/inference", {
      method: "POST",
      body: form,
      redirect: "error",
      signal: requestSignal,
    });
  // The server can close an idle connection just as it is used again.
  // Transcribing the same clip twice is harmless, so try once more.
  const res = await send()
    .catch((error) => {
      if (!["ECONNRESET", "UND_ERR_SOCKET"].includes(error?.cause?.code))
        throw error;
      return send();
    })
    .catch((error) => {
      if (error.message === "fetch failed")
        throw Error(
          "Local Whisper disconnected. Restart whisper-server and try again.",
        );
      throw timeout(error);
    });
  if (!res.ok)
    throw Error("Local speech recognition failed. Check whisper-server.");
  const data = await res.json().catch((error) => {
    if (requestSignal.aborted || error?.name === "TimeoutError")
      throw timeout(requestSignal.reason ?? error);
    throw Error("Local speech recognition failed. Check whisper-server.");
  });
  const text = data?.text;
  if (typeof text !== "string") throw Error("Missing local transcript.");
  const trimmed = text
    .trim()
    .replace(/[.!?。]+$/u, "")
    .trim();
  if (hint && hint.replace(/[.。]+$/u, "") === trimmed) return "";
  return /^(?:\[.*\]|\(.*\)|♪.*|you|thank you|thanks for watching)$/i.test(
    trimmed,
  )
    ? ""
    : trimmed;
}
module.exports = {
  useBundledVoice,
  hasBundledVoice,
  audioContext,
  WhisperUnavailable,
  studioId,
  endpoint,
  localModel,
  ready,
  discover,
  localSetup,
  studioModel,
  verifyOllama,
  transcribe,
  timeoutError,
};
