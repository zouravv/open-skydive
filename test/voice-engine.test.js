const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { VoiceEngine, modelFile } = require("../app/voice-engine");
const {
  useBundledVoice,
  audioContext,
  endpoint,
  ready,
  transcribe,
  WhisperUnavailable,
} = require("../app/local-services");

function fixture(healthy = () => true, overrides = {}) {
  const started = [];
  const engine = new VoiceEngine("C:\\Voice", {
    run(file, args, options) {
      const child = new EventEmitter();
      Object.assign(child, { pid: 7, args, options, killed: 0 });
      child.kill = () => child.killed++;
      started.push(child);
      return child;
    },
    request: async (url) =>
      url.endsWith("/inference")
        ? Response.json({ text: "" })
        : healthy(url)
          ? Response.json({ status: "ok" })
          : Response.json({ status: "loading model" }, { status: 503 }),
    port: async () => 4321,
    bind() {},
    ...overrides,
  });
  return { engine, started };
}

test("voice starts once, only on this computer and behind a private path", async () => {
  const { engine, started } = fixture();
  await Promise.all([engine.ensure(), engine.ensure()]);
  assert.equal(started.length, 1);
  const { args, options } = started[0];
  assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
  assert.equal(args[args.indexOf("--model") + 1], modelFile);
  assert(args.includes("--vad"));
  assert.equal(options.cwd, "C:\\Voice");
  assert.match(engine.url, /^http:\/\/127\.0\.0\.1:4321\/[0-9a-f]{32}$/);
});

test("voice waits for its model and restarts after a crash", async () => {
  let checks = 0;
  const { engine, started } = fixture(() => ++checks > 2);
  await engine.ensure();
  assert.equal(checks, 3);
  started[0].emit("exit");
  await engine.ensure();
  assert.equal(started.length, 2);
  engine.stop();
  assert.equal(started[1].killed, 1);
});

test("a failed start stops the process and a later try can work", async () => {
  let healthy = false;
  const { engine, started } = fixture(() => healthy, { timeout: 150 });
  await assert.rejects(engine.ensure(), /could not start/);
  assert.equal(started[0].killed, 1);
  healthy = true;
  await engine.ensure();
  assert.equal(started.length, 2);
});

test("speech requests use the included engine unless a port is set", async () => {
  const { engine } = fixture();
  try {
    assert.equal(
      useBundledVoice(engine, { OPEN_SKYDIVE_WHISPER_PORT: "9000" }),
      null,
    );
    assert.equal(endpoint("whisper", {}), "http://127.0.0.1:8178");
    useBundledVoice(engine, {});
    const urls = [];
    await ready("whisper", async (url) => {
      urls.push(url);
      return Response.json({ status: "ok" });
    });
    const text = await transcribe(
      "data:audio/wav;base64,AA==",
      async (url, { body }) => {
        urls.push(url);
        assert.equal(body.get("audio_ctx"), "512");
        return Response.json({ text: " Scroll down." });
      },
      new AbortController().signal,
      "en",
    );
    assert.equal(text, "Scroll down");
    assert.deepEqual(urls, [engine.url + "/health", engine.url + "/inference"]);

    const broken = fixture(() => false, { timeout: 50 }).engine;
    useBundledVoice(broken, {});
    await assert.rejects(
      ready("whisper"),
      (error) =>
        error instanceof WhisperUnavailable && /type your command/.test(error),
    );
  } finally {
    useBundledVoice(null, {});
  }
});

test("long dictation keeps Whisper's full listening window", () => {
  assert.equal(audioContext(2 * 32000), 512);
  assert.equal(audioContext(12 * 32000), 856);
  assert.equal(audioContext(28 * 32000), 0);
});
