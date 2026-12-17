// Plays spoken sentences in real time and measures when the first action runs,
// with and without an early start. The model is simulated with a fixed delay.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { VoiceEngine } = require("../app/voice-engine");
const { useBundledVoice, ready } = require("../app/local-services");
const { CustomGateway } = require("../app/vercel");

const modelDelay = 1200;
const block = 640; // 20 ms at 16 kHz
const file = join(mkdtempSync(join(tmpdir(), "open-skydive-early-")), "s.wav");
function speak(text) {
  execFileSync("powershell", [
    "-NoProfile",
    "-Command",
    `Add-Type -AssemblyName System.Speech
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono')
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile('${file}', $f); $s.Speak('${text}'); $s.Dispose()`,
  ]);
  const wav = readFileSync(file);
  let pcm = wav.subarray(wav.indexOf("data") + 8);
  // Measure from the last sound, not from the silence the voice adds.
  let end = pcm.length - (pcm.length % 2);
  while (end > 2 && Math.abs(pcm.readInt16LE(end - 2)) < 300) end -= 2;
  return pcm.subarray(0, end);
}
async function play(pcm, early) {
  const start = performance.now();
  const acts = [];
  const requests = [];
  let finished;
  const done = new Promise((resolve) => (finished = resolve));
  const client = new CustomGateway(
    null,
    {
      model: "simulated",
      baseUrl: "http://127.0.0.1:9/v1",
      language: "en",
      preferences: "",
      early,
      free: () => true,
      arm() {},
      cancel() {},
      status() {},
      partial() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async (steps) => {
        for (const s of steps)
          acts.push({ at: performance.now() - start, step: s });
      },
      done: finished,
      error: (message) => finished("Error: " + message),
    },
    async (url, init) => {
      if (!String(url).startsWith("http://127.0.0.1:9/"))
        return fetch(url, init);
      const { messages } = JSON.parse(init.body);
      requests.push(JSON.stringify(messages.at(-1).content[0]));
      await delay(modelDelay, undefined, { signal: init.signal });
      const acted = messages.some((m) => m.role === "tool");
      return Response.json({
        choices: [
          {
            message: acted
              ? { content: "Finished" }
              : {
                  tool_calls: [
                    {
                      id: "c" + requests.length,
                      function: {
                        name: "desktop",
                        arguments: '{"steps":[{"action":"click","x":5,"y":5}]}',
                      },
                    },
                  ],
                },
          },
        ],
      });
    },
  );
  const audio = Buffer.concat([
    Buffer.alloc(block * 15),
    pcm,
    Buffer.alloc(block * 150),
  ]);
  const spoken = 300 + pcm.length / 32;
  for (let i = 0; (i + 1) * block <= audio.length; i++) {
    await delay(Math.max(0, start + i * 20 - performance.now()));
    client.audio(audio.subarray(i * block, (i + 1) * block));
  }
  const answer = await Promise.race([done, delay(20000, "Timed out")]);
  client.close();
  return {
    first: Math.round(acts[0]?.at - spoken),
    acts: acts.map((a) => a.step.text ?? a.step.action),
    requests,
    answer,
  };
}
(async () => {
  const engine = useBundledVoice(VoiceEngine.find());
  assert(engine, "Run npm run voice first");
  try {
    await ready("whisper");
    const sentences = [
      "Open YouTube, and then play the first video about relaxing piano music for studying.",
      "Click the search box.",
    ];
    for (const sentence of sentences) {
      const pcm = speak(sentence);
      const before = await play(pcm, false);
      const after = await play(pcm, true);
      console.log(sentence);
      console.log("  first action after the last word, off:", before.first);
      console.log("  first action after the last word, on: ", after.first);
      console.log("  ", JSON.stringify(after));
      assert.equal(after.answer, "Finished");
      // Shared test machines stall, so a short command gets some room.
      assert(after.first < before.first + 400, "An early start was slower");
      if (sentence.startsWith("Open")) {
        assert.equal(after.acts[0], "https://www.youtube.com/");
        assert(after.first < 0, "Must act before the sentence ends");
        assert.equal(after.acts.filter((a) => /youtube/.test(a)).length, 1);
      }
      assert.equal(after.acts.filter((a) => a === "click").length, 1);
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
