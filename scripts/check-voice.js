// Speaks real commands with two Windows voices and checks what the engine
// hears. Noise and silence must never turn into a command.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { VoiceEngine } = require("../app/voice-engine");
const { useBundledVoice, ready, transcribe } = require("../app/local-services");
const { wave } = require("../app/speech");

const phrases = [
  "Scroll down",
  "Open Chrome",
  "Open calculator",
  "New tab",
  "Open WhatsApp",
  "Open Excel",
  "Close tab",
  "Zoom in",
  "Click the search box",
  "Open Chrome, go to YouTube and play some piano music",
  "Open the downloads folder and show me the newest file",
  "Scroll to the bottom of this page and click the button that says continue",
];
const voices = ["Microsoft David Desktop", "Microsoft Zira Desktop"];
const plain = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z ]/g, "")
    .trim();

function speak(phrase, voice, file) {
  execFileSync("powershell", [
    "-NoProfile",
    "-Command",
    `Add-Type -AssemblyName System.Speech
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono')
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('${voice}')
$s.SetOutputToWaveFile('${file}', $f); $s.Speak('${phrase}.'); $s.Dispose()`,
  ]);
  const wav = readFileSync(file);
  const start = wav.indexOf("data") + 8;
  // The app keeps a little quiet on both sides of a command.
  const quiet = Buffer.alloc(16000);
  return Buffer.concat([quiet, wav.subarray(start), quiet]);
}
function noise(level, seconds) {
  const pcm = Buffer.alloc(seconds * 32000);
  let seed = 7;
  for (let i = 0; i < pcm.length; i += 2) {
    seed = (seed * 16807) % 2147483647;
    pcm.writeInt16LE(Math.round((seed / 2147483647 - 0.5) * level), i);
  }
  return pcm;
}
(async () => {
  const engine = useBundledVoice(VoiceEngine.find());
  assert(engine, "Run npm run voice first");
  const hear = (pcm, language) =>
    transcribe(wave(pcm, 16000), fetch, new AbortController().signal, language);
  const start = performance.now();
  await ready("whisper");
  console.log("Voice ready in", Math.round(performance.now() - start), "ms");
  await hear(noise(0, 1), "en");
  const file = join(
    mkdtempSync(join(tmpdir(), "open-skydive-voice-")),
    "speech.wav",
  );
  const missed = [];
  try {
    for (const voice of voices)
      for (const phrase of phrases) {
        const pcm = speak(phrase, voice, file);
        for (const language of ["en", "auto"]) {
          const begin = performance.now();
          const text = await hear(pcm, language);
          const ms = Math.round(performance.now() - begin);
          console.log(phrase, "→", text, `(${language}, ${ms} ms)`);
          if (language === "en" && plain(text) !== plain(phrase))
            missed.push(phrase + " → " + text);
          // Repeating a phrase would repeat its actions.
          assert(text.length < phrase.length * 1.3 + 8, "Repeated: " + text);
          // Automatic mode runs a second pass to find the language, and shared
          // test machines stall, so only the recommended mode has a limit.
          if (language === "en") assert(ms < 9000, phrase + ": " + ms + " ms");
        }
      }
    for (const level of [0, 300, 3000, 12000])
      for (const seconds of [1, 2, 4])
        for (const language of ["en", "auto"]) {
          const text = await hear(noise(level, seconds), language);
          if (text) missed.push(`noise ${level}, ${seconds} s → ${text}`);
        }
    console.log("Missed:", missed);
    assert(missed.length <= 2 && !missed.some((m) => m.startsWith("noise")));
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
