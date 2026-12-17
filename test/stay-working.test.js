const test = require("node:test");
const assert = require("node:assert/strict");
const { Speech } = require("../app/speech");
const { Visibility } = require("../app/visibility");
const { alignWindowsPointer, watchMovement } = require("../app/input-guard");

function speech() {
  const heard = [],
    submitted = [],
    partials = [];
  const s = new Speech(
    () => {},
    (audio) => submitted.push(audio),
    () => {},
    16000,
  );
  s.useLocalTranscription(
    async (_, signal, partial) => {
      heard.push({ signal, partial: !!partial });
      return "open chrome";
    },
    (text) => partials.push(text),
    true,
  );
  const push = (n, loud) => {
    for (let i = 0; i < n; i++) s.push(Buffer.alloc(640, loud ? 20 : 0));
  };
  return { s, push, heard, submitted, partials };
}

test("words appear while speaking, even with tiny gaps between them", async () => {
  const { push, heard, submitted, partials } = speech();
  push(12, true);
  push(3);
  push(8, true);
  await new Promise(setImmediate);
  assert.equal(heard[0].partial, true);
  assert.equal(heard[0].signal.aborted, false);
  assert.deepEqual(partials, ["open chrome"]);
  assert.deepEqual(submitted, []);
});

test("a short pause keeps one request and a longer one starts it", () => {
  const { push, submitted } = speech();
  push(20, true);
  push(25);
  push(20, true);
  assert.equal(submitted.length, 0);
  push(35);
  assert.equal(submitted.length, 1);
});

test("Enter submits speech at once and only once", () => {
  const { s, push, submitted } = speech();
  assert.equal(s.finish(), false);
  push(20, true);
  assert.equal(s.finish(), true);
  assert.equal(s.finish(), false);
  push(40);
  assert.equal(submitted.length, 1);
});

test("the overlay bar never hides, leaves screenshots and lets clicks through", () => {
  const calls = [];
  const win = {
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 100, height: 50 }),
    hide: assert.fail,
    moveTop() {},
    setContentProtection: (on) => calls.push(["unseen", on]),
    setIgnoreMouseEvents: (on) => calls.push(["through", on]),
  };
  const v = new Visibility(win, true);
  assert.equal(v.park(), true);
  assert.equal(v.park(), false);
  assert.equal(v.park({ x: 200, y: 10 }), false);
  assert.equal(v.park({ x: 20, y: 10 }), true);
  v.solid();
  v.restore();
  v.restore();
  assert.deepEqual(calls, [
    ["unseen", true],
    ["through", true],
    ["through", false],
    ["unseen", false],
  ]);
});

test("a moving mouse neither stops a task nor redirects its click", (t) => {
  const { platform } = process;
  Object.defineProperty(process, "platform", { value: "win32" });
  t.after(() =>
    Object.defineProperty(process, "platform", { value: platform }),
  );
  const moved = watchMovement("relaxed");
  assert.equal(moved({ x: 0, y: 0 }, 0), false);
  assert.equal(moved({ x: 900, y: 500 }, 10), false);
  const target = { x: 10, y: 10 };
  let reads = 0;
  const jitter = (steady) => ({
    dipToScreenPoint: (p) => p,
    getCursorScreenPoint: () => (++reads > steady ? target : { x: 400, y: 1 }),
  });
  let moves = 0;
  const align = (steady) => {
    reads = 0;
    alignWindowsPointer(
      target,
      { x: 400, y: 1 },
      jitter(steady),
      () => moves++,
      "relaxed",
    );
  };
  align(5);
  assert(moves > 5);
  assert.throws(() => align(Infinity), /moved off target/);
});
