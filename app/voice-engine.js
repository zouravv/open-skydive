const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { existsSync } = require("node:fs");
const { createServer } = require("node:net");
const { availableParallelism } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const modelFile = "ggml-base-q5_1.bin";
const detectorFile = "silero-v6.2.0.bin";

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Windows leaves child processes running if the app crashes. Tie the speech
// engine to this process so it can never outlive OpenSkydive.
let job;
function closeWithApp(pid) {
  if (process.platform !== "win32") return;
  const kernel = require("koffi").load("kernel32.dll");
  const open = kernel.func("void *OpenProcess(uint32_t, int, uint32_t)");
  const assign = kernel.func("int AssignProcessToJobObject(void *, void *)");
  const close = kernel.func("int CloseHandle(void *)");
  if (!job) {
    const create = kernel.func("void *CreateJobObjectW(void *, void *)");
    const set = kernel.func(
      "int SetInformationJobObject(void *, int, void *, uint32_t)",
    );
    const limits = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    limits.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    const handle = create(null, null);
    if (!handle || !set(handle, 9, limits, limits.length))
      throw Error("Could not prepare voice.");
    job = handle;
  }
  const child = open(0x0101, 0, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
  try {
    if (!child || !assign(job, child)) throw Error("Could not prepare voice.");
  } finally {
    if (child) close(child);
  }
}

// Runs the speech engine that ships in the installer. It listens only on this
// computer, on a random port and behind a random path that web pages can't guess.
class VoiceEngine {
  constructor(
    dir,
    {
      run = spawn,
      request = fetch,
      port = freePort,
      bind = closeWithApp,
      timeout = 30000,
    } = {},
  ) {
    Object.assign(this, { dir, run, request, port, bind, timeout });
  }
  // The installer puts the engine in its resources. A source checkout can
  // build one into vendor/voice.
  static find(resources, platform = process.platform) {
    const dir = resources
      ? join(resources, "voice")
      : join(__dirname, "../vendor/voice");
    const engine = new VoiceEngine(dir);
    engine.file = join(
      dir,
      platform === "win32" ? "whisper-server.exe" : "whisper-server",
    );
    return [engine.file, join(dir, modelFile), join(dir, detectorFile)].every(
      existsSync,
    )
      ? engine
      : null;
  }
  get url() {
    return this.session?.url;
  }
  // Concurrent callers share one start. A stopped engine starts again.
  ensure() {
    if (!this.session || this.session.ended) this.session = this.open();
    return this.session.ready;
  }
  open() {
    const session = { ended: false };
    session.ready = this.start(session).catch((error) => {
      this.end(session);
      throw error;
    });
    return session;
  }
  async start(session) {
    const port = await this.port();
    const path = "/" + randomBytes(16).toString("hex");
    if (session.ended) throw Error("Voice stopped.");
    const child = (session.child = this.run(
      this.file,
      [
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--request-path",
        path,
        // Relative, because the engine can't read every Windows user name.
        "--model",
        modelFile,
        "--threads",
        String(Math.max(2, Math.min(6, availableParallelism() >> 1))),
        "--suppress-nst",
        // Whisper invents sentences for noise. Only pass it real speech.
        "--vad",
        "--vad-model",
        detectorFile,
        "--vad-speech-pad-ms",
        "200",
      ],
      { cwd: this.dir, windowsHide: true, stdio: "ignore" },
    ));
    const ended = () => (session.ended = true);
    child.once("error", ended);
    child.once("exit", ended);
    if (child.pid) this.bind(child.pid);
    session.url = "http://127.0.0.1:" + port + path;
    const deadline = Date.now() + this.timeout;
    while (!session.ended && Date.now() < deadline) {
      const healthy = await this.request(session.url + "/health", {
        redirect: "error",
        signal: AbortSignal.timeout(1000),
      })
        .then(async (res) => res.ok && (await res.json()).status === "ok")
        .catch(() => false);
      if (healthy) {
        this.warm(session);
        return;
      }
      await delay(100);
    }
    throw Error("Voice could not start.");
  }
  // The first request is the slowest. Spend it on silence while the person is
  // still speaking. A failure here is harmless.
  warm(session) {
    const wav = Buffer.alloc(44 + 32000);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(32000, 40);
    const form = new FormData();
    form.append("file", new Blob([wav]), "warm.wav");
    form.append("audio_ctx", "512");
    form.append("language", "en");
    this.request(session.url + "/inference", {
      method: "POST",
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }).catch(() => {});
  }
  end(session) {
    session.ended = true;
    session.child?.kill();
  }
  stop() {
    if (this.session) this.end(this.session);
    this.session = null;
  }
}
module.exports = { VoiceEngine, modelFile };
