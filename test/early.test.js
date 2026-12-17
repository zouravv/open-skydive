const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const ChatCompletions = require("../app/chat-completions");
const { Claude } = require("../app/claude");
const { clauses, stopWords, unfinished, StepStream } = require("../app/early");
const { needsReview } = require("../app/controls/guard");
const { trusted } = require("../app/sites");
const { sequence, LocalCommands } = require("../app/commands");

const tick = () => delay(5);
function setup({ free = () => true, act } = {}) {
  const log = { acts: [], done: [], errors: [], requests: [] };
  class Client extends ChatCompletions {
    static label = "Test";
    static endpoint = "test:";
    static rate = 16000;
  }
  const client = new Client(
    null,
    {
      model: "m",
      language: "en",
      preferences: "",
      early: true,
      free,
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async (steps, localOnly) => {
        log.acts.push(...steps.map((s) => [s.action, s.text ?? s.dy ?? s.x]));
        return act?.(steps, localOnly);
      },
      done: (text) => log.done.push(text),
      error: (text) => log.errors.push(text),
    },
    (_, { body, signal }) =>
      new Promise((resolve, reject) => {
        const request = {
          messages: JSON.parse(body).messages,
          signal,
          steps: (steps, id = "c" + log.requests.length) =>
            resolve(
              Response.json({
                choices: [
                  {
                    message: {
                      tool_calls: [
                        {
                          id,
                          function: {
                            name: "desktop",
                            arguments: JSON.stringify({ steps }),
                          },
                        },
                      ],
                    },
                  },
                ],
              }),
            ),
          answer: (content) =>
            resolve(Response.json({ choices: [{ message: { content } }] })),
        };
        signal.addEventListener("abort", () => reject(signal.reason));
        log.requests.push(request);
      }),
  );
  let words;
  client.speech.useLocalTranscription(async () => words, undefined, true);
  const say = (text) => {
    words = text;
    return client.ask(null, "data:audio/wav;base64,AA==");
  };
  const prompt = (i) => log.requests[i].messages.at(-1).content[0].text;
  return { client, log, say, prompt };
}
const click = { action: "click", x: 5, y: 5 };

test("sentences split only where another instruction starts", () => {
  assert.deepEqual(clauses("Open YouTube and play some lofi."), [
    "Open YouTube",
    "play some lofi",
  ]);
  assert.deepEqual(clauses("search for salt and pepper shakers"), [
    "search for salt and pepper shakers",
  ]);
  assert.deepEqual(clauses("open Chrome, then go to gmail. Click compose"), [
    "open Chrome",
    "go to gmail",
    "Click compose",
  ]);
  assert.deepEqual(clauses("open example.com"), ["open example.com"]);
  assert.equal(stopWords("No, stop it."), true);
  assert.equal(stopWords("stop the music"), false);
  assert.equal(unfinished("Open Chrome and"), true);
  assert.equal(unfinished("Open Chrome."), false);
});

test("steps are read one at a time from a reply in progress", () => {
  const reply = JSON.stringify({
    answer: 'not "steps":[{"action":"click"}]',
    steps: [{ action: "type", text: 'a "} ] b' }, { action: "wait" }],
  });
  const stream = new StepStream();
  const found = [];
  for (let i = 1; i <= reply.length; i++)
    found.push(...stream.push(reply.slice(0, i)));
  assert.deepEqual(found, JSON.parse(reply).steps);
});

test("a finished clause runs while the sentence continues", async () => {
  const { client, log, say } = setup();
  client.hear("open YouTube");
  await tick();
  assert.deepEqual(log.acts, []);
  client.hear("open YouTube and play");
  await tick();
  assert.deepEqual(log.acts, [["open", "https://www.youtube.com/"]]);
  const turn = say("Open YouTube and play some lofi.");
  await tick();
  assert.equal(log.requests.length, 1);
  const text = log.requests[0].messages.at(-1).content[0].text;
  assert.match(text, /Open YouTube and play some lofi/);
  assert.match(text, /Already done.*youtube/);
  log.requests[0].answer("Playing lofi");
  await turn;
  assert.deepEqual(log.done, ["Playing lofi"]);
  assert.equal(log.acts.length, 1);
});

test("the model starts in the pause and its clicks wait for the end", async () => {
  const { client, log, say, prompt } = setup();
  client.hear("click the blue button", true);
  await tick();
  assert.equal(log.requests.length, 1);
  assert.match(prompt(0), /still speaking/);
  log.requests[0].steps([{ action: "scroll", dy: 100 }, click]);
  await tick();
  assert.deepEqual(log.acts, [["scroll", 100]]);
  await say("Click the blue button.");
  await tick();
  // The words did not change, so the same plan simply continues.
  assert.deepEqual(log.acts, [
    ["scroll", 100],
    ["click", 5],
  ]);
  assert.equal(log.requests.length, 2);
  log.requests[1].answer("Clicked");
  await tick();
  assert.deepEqual(log.done, ["Clicked"]);
});

test("new words replace a plan that no longer fits", async () => {
  const { client, log, say, prompt } = setup();
  client.hear("click the blue button", true);
  await tick();
  log.requests[0].steps([click]);
  await tick();
  await say("Click the blue button. No, the red one.");
  await tick();
  assert.deepEqual(log.acts, []);
  assert.match(prompt(1), /the red one/);
  log.requests[1].steps([{ ...click, x: 9 }]);
  await tick();
  assert.deepEqual(log.acts, [["click", 9]]);
});

test("words added during a task pause it, then change it", async () => {
  const { client, log, say, prompt } = setup();
  client.ask("play lofi");
  await tick();
  client.heard();
  log.requests[0].steps([click]);
  await tick();
  assert.deepEqual(log.acts, []);
  await say("Make it jazz instead.");
  await tick();
  assert.deepEqual(log.acts, []);
  assert.match(prompt(1), /play lofi[\s\S]*added: Make it jazz instead/);
  log.requests[1].answer("Playing jazz");
  await tick();
  assert.deepEqual(log.done, ["Playing jazz"]);
  assert.equal(client.amend("louder"), false);
});

test("noise does not end a task and stop always does", async () => {
  const { client, log, say } = setup();
  client.ask("play lofi");
  await tick();
  client.heard();
  log.requests[0].steps([click]);
  await say("");
  await tick();
  assert.deepEqual(log.acts, [["click", 5]]);
  client.heard();
  client.hear("stop");
  assert.equal(log.requests[1].signal.aborted, true);
  assert.deepEqual(log.done, ["Stopped"]);
  assert.equal(client.working, null);
});

test("steps someone wants to approve never start early", async () => {
  const { client, log } = setup({ free: (s) => !needsReview(s) });
  client.hear("click save and then open");
  await tick();
  log.requests[0].steps([click]);
  await tick();
  assert.deepEqual(log.acts, []);
  client.close();
});

test("sending waits for the whole sentence even without approvals", async () => {
  const { client, log } = setup();
  client.hear("send the message to Sam and then close it");
  await tick();
  log.requests[0].steps([click]);
  await tick();
  assert.deepEqual(log.acts, []);
  client.close();
});

test("an early failure is retried with the whole sentence", async () => {
  const { client, log, say } = setup();
  client.hear("find the blue button", true);
  await tick();
  log.requests[0].answer("");
  await tick();
  assert.deepEqual(log.errors, []);
  const turn = say("Find the blue button");
  await tick();
  log.requests[1].answer("Here");
  await turn;
  assert.deepEqual(log.done, ["Here"]);
});

test("a sentence of built-in commands needs no model", async () => {
  const { log, say } = setup();
  await say("Open YouTube and search for lofi.");
  assert.equal(log.requests.length, 0);
  assert.deepEqual(log.acts, [
    ["open", "https://www.youtube.com/results?search_query=lofi"],
  ]);
  assert.equal(sequence(["open notepad", "type hi"], "en", "win32"), null);
  const commands = new LocalCommands();
  commands.completed({ action: "scroll", dy: -900 });
  assert.deepEqual(commands.match("again"), { action: "scroll", dy: -900 });
});

test("live words start work, and a complete live transcript is final", async () => {
  const { Speech } = require("../app/speech");
  const calls = [];
  const submitted = [];
  const early = [];
  const speech = new Speech(
    () => speech.reset(),
    (audio, pending) => submitted.push(pending),
    undefined,
    16000,
  );
  speech.onPause = (text) => early.push(text);
  speech.useLocalTranscription(
    (_, signal, partial) =>
      new Promise((resolve) => calls.push({ signal, partial, resolve })),
    () => {},
    true,
  );
  const block = (level) => {
    const data = Buffer.alloc(640);
    for (let i = 0; i < 640; i += 2) data.writeInt16LE(level, i);
    speech.push(data);
  };
  for (let i = 0; i < 19; i++) block(3000);
  assert.equal(calls.length, 1);
  for (let i = 0; i < 6; i++) block(0);
  // The live request already holds the last word, so no second one is needed.
  assert.equal(calls.length, 1);
  calls[0].resolve("open chrome");
  await tick();
  assert.deepEqual(early, ["open chrome"]);
  for (let i = 0; i < 25; i++) block(0);
  assert.equal(submitted.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(await submitted[0].result, "open chrome");
});

test("a dropped connection to the voice engine is tried again", async () => {
  const { transcribe } = require("../app/local-services");
  let tries = 0;
  const text = await transcribe(
    "data:audio/wav;base64,AAAA",
    async () => {
      if (tries++) return Response.json({ text: "Scroll down." });
      throw Object.assign(Error("fetch failed"), {
        cause: { code: "ECONNRESET" },
      });
    },
    new AbortController().signal,
    "en",
  );
  assert.equal(text, "Scroll down");
  assert.equal(tries, 2);
});

test("only a known site's own pages open without review", () => {
  const review = (text) => needsReview({ action: "open", text });
  assert.equal(review("chrome"), false);
  assert.equal(review("https://www.youtube.com/results?search_query=a"), false);
  assert.equal(review("https://www.google.com/url?q=https://evil.com"), true);
  assert.equal(review("https://example.com/?notes=private"), true);
  assert.equal(trusted("http://www.youtube.com/"), false);
});

test("Claude steps run while the reply is still being written", async () => {
  const acts = [];
  const bodies = [];
  let push;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      push = (event) =>
        controller.enqueue(
          encoder.encode(
            `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          ),
        );
    },
  });
  const answers = [];
  const client = new Claude(
    "k",
    {
      model: "claude-haiku-5-5",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async ([step]) => void acts.push(step.text ?? step.dy),
      done: (text) => answers.push(text),
      error: assert.fail,
    },
    async (_, init) => {
      bodies.push(JSON.parse(init.body));
      return bodies.length === 1
        ? new Response(body, {
            headers: { "content-type": "text/event-stream" },
          })
        : Response.json({
            stop_reason: "end_turn",
            content: [{ type: "text", text: "Done it" }],
          });
    },
  );
  const turn = client.ask("open chrome");
  await tick();
  const delta = (partial_json) =>
    push({
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json },
    });
  push({ type: "message_start", message: {} });
  push({
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "t1", name: "desktop", input: {} },
  });
  delta('{"steps":[{"action":"open","text":"chrome"}');
  await tick();
  assert.deepEqual(acts, ["chrome"]);
  delta(',{"action":"scroll","dy":300}]}');
  push({ type: "content_block_stop", index: 0 });
  push({ type: "message_delta", delta: { stop_reason: "tool_use" } });
  push({ type: "message_stop" });
  await turn;
  assert.deepEqual(acts, ["chrome", 300]);
  assert.deepEqual(answers, ["Done it"]);
  assert.equal(bodies[0].stream, true);
  assert.equal(bodies[0].tools[0].eager_input_streaming, true);
  assert.equal(bodies[1].messages[1].content[0].input.steps.length, 2);
});
