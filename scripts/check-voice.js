// Speaks real commands with a Windows voice and checks what the engine hears.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { VoiceEngine } = require("../app/voice-engine");
const { useBundledVoice, ready, transcribe } = require("../app/local-services");
const { local } = require("../app/commands");

const phrases = {
  "Scroll down.": "scroll",
  "Open calculator.": "open",
  "Open Chrome.": "open",
  "New tab.": "press",
  "Open Chrome, go to YouTube and search for piano music, then play the first video.":
    null,
};
(async () => {
  const engine = useBundledVoice(VoiceEngine.find());
  assert(engine, "Run npm run voice first");
  const dir = mkdtempSync(join(tmpdir(), "open-skydive-voice-"));
  const start = performance.now();
  await ready("whisper");
  const readyMs = Math.round(performance.now() - start);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  console.log("Voice ready in", readyMs, "ms");
  try {
    for (const [phrase, action] of Object.entries(phrases)) {
      const file = join(dir, "speech.wav");
      execFileSync("powershell", [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.Speech
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono')
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile('${file}', $f); $s.Speak('${phrase}'); $s.Dispose()`,
      ]);
      for (const language of ["en", "auto"]) {
        const begin = performance.now();
        const text = await transcribe(
          "data:audio/wav;base64," + readFileSync(file).toString("base64"),
          fetch,
          new AbortController().signal,
          language,
        );
        const ms = Math.round(performance.now() - begin);
        if (!action) assert.match(text, /youtube.*piano music.*first video/i);
        console.log(phrase, "→", text, `(${language}, ${ms} ms)`);
        if (language === "en" && action)
          assert.equal(local(text, "en", "win32")?.action, action, text);
      }
    }
  } finally {
    engine.stop();
  }
})().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
