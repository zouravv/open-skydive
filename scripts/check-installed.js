// Installs the real Setup file, uses the installed app, then removes it.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const {
  existsSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const WebSocket = require("ws");

const dist = join(__dirname, "../dist");
const running = (name) =>
  execFileSync("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/NH"], {
    encoding: "utf8",
  })
    .toLowerCase()
    .includes(name.toLowerCase());
async function until(check, what, ms = 40000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await wait(250);
  }
  throw Error("Timed out: " + what, { cause: last });
}
(async () => {
  const setup = readdirSync(dist).find((f) => f.endsWith("-Setup.exe"));
  assert(setup, "Build the installer first");
  execFileSync(join(dist, setup), ["/S"]);
  const programs = join(process.env.LOCALAPPDATA, "Programs");
  const folder = await until(
    () =>
      readdirSync(programs)
        .map((name) => join(programs, name))
        .find((dir) => existsSync(join(dir, "OpenSkydive.exe"))),
    "installed app",
  );
  console.log("Installed to", folder);
  assert(existsSync(join(folder, "resources/voice/whisper-server.exe")));
  assert(existsSync(join(folder, "resources/LICENSE")));

  const app = spawn(
    join(folder, "OpenSkydive.exe"),
    [
      "--remote-debugging-port=9333",
      "--user-data-dir=" + mkdtempSync(join(tmpdir(), "open-skydive-app-")),
    ],
    { stdio: "ignore" },
  );
  const page = await until(
    async () =>
      (await (await fetch("http://127.0.0.1:9333/json")).json()).find((p) =>
        p.url.endsWith("bar.html"),
      ),
    "command bar",
  );
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) =>
    socket.once("open", resolve).once("error", reject),
  );
  let id = 0;
  const send = (method, params) =>
    new Promise((resolve) => {
      const current = ++id;
      socket.on("message", function listen(data) {
        const msg = JSON.parse(data);
        if (msg.id !== current) return;
        socket.off("message", listen);
        resolve(msg.result);
      });
      socket.send(JSON.stringify({ id: current, method, params }));
    });
  const run = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw Error(JSON.stringify(exceptionDetails));
    return result.value;
  };
  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(dist, name + ".png"), Buffer.from(data, "base64"));
  };
  await until(() => run('!$("settings").hidden && !!prefs'), "settings");
  await run('$("provider").value="claude";loadProvider()');
  await until(() => run("canSpeak()"), "built-in voice");
  assert(running("whisper-server.exe"));
  await shot("windows-model");
  await run('tabs("Voice")');
  await wait(300);
  console.log(await run('$("voiceState").textContent'));
  await shot("windows-voice");
  await run("closeSettings()");
  await run('sky.send("command","label Hello")');
  await until(
    () => run('/Done|Marked/.test($("answer").textContent)'),
    "label",
  );
  const press = async (key) => {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: 13,
        ...(type === "keyDown" ? { text: "\r" } : {}),
      });
  };
  const answered = (what) =>
    until(() => run('/Done|Marked/.test($("answer").textContent)'), what);
  await run('status("");input.focus()');
  await send("Input.insertText", { text: "label Hi" });
  await press("Enter");
  await answered("Enter to run the command");
  console.log("Enter runs a command");
  // Voice typing arrives as whole phrases and runs after a pause.
  await run('status("");input.focus()');
  await send("Input.insertText", { text: "label Dictated words" });
  await answered("dictated phrase to run by itself");
  assert.equal(await run("input.value"), "");
  console.log("Dictation runs by itself");
  // Keep moving the mouse during real work.
  const jitter = spawn(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Add-Type -AssemblyName System.Windows.Forms
for ($i = 0; $i -lt 1500; $i++) {
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point((300 + ($i * 37) % 500), (300 + ($i * 23) % 300))
  Start-Sleep -Milliseconds 15
}`,
    ],
    { stdio: "ignore" },
  );
  await wait(1500);
  await run('sky.send("command","open notepad")');
  await until(() => running("notepad.exe"), "Notepad");
  await wait(2500);
  for (const command of ["type still working", "scroll down", "press end"]) {
    await run(`status("");sky.send("command",${JSON.stringify(command)})`);
    await until(
      () => run('!busy && !!$("answer").textContent'),
      command + " to finish",
    );
    const answer = await run('$("answer").textContent');
    console.log(command, "→", answer);
    assert.match(answer, /Done/);
  }
  jitter.kill();
  console.log("Kept working while the mouse moved");
  await run('sky.send("command","open chrome")');
  await until(() => running("chrome.exe"), "Chrome");
  console.log("Opened Chrome");
  await shot("windows-bar");

  // A crash must not leave the speech engine behind.
  execFileSync("taskkill", ["/F", "/PID", String(app.pid)]);
  await until(() => !running("whisper-server.exe"), "voice to stop", 10000);
  console.log("Voice stopped with the app");
  await wait(2000);
  const uninstall = readdirSync(folder).find((f) => /^Uninstall/.test(f));
  execFileSync(join(folder, uninstall), ["/S"]);
  await until(
    () => !existsSync(join(folder, "OpenSkydive.exe")),
    "removal",
    60000,
  );
  console.log("Uninstalled");
})().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
