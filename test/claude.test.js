const test = require("node:test");
const assert = require("node:assert/strict");
const { Claude, claudeModels } = require("../app/claude");
const { saveConfig, readKey, availableKey } = require("../app/providers");

const frame = "data:image/jpeg;base64,AA==";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
const callbacks = (overrides) => ({
  model: "claude-haiku-5-5",
  preferences: "",
  arm() {},
  cancel() {},
  status() {},
  frame: async () => frame,
  act: assert.fail,
  error: assert.fail,
  done: assert.fail,
  ...overrides,
});
const click = { action: "click", x: 10, y: 20 };

test("Claude runs a tool call and replays its signed blocks", async () => {
  const bodies = [],
    acted = [],
    answers = [];
  const first = [
    { type: "thinking", thinking: "", signature: "sig" },
    {
      type: "tool_use",
      id: "toolu_1",
      name: "desktop",
      input: { steps: [click] },
    },
  ];
  await new Claude(
    "sk-ant-api03-x",
    callbacks({
      act: async (steps) => void acted.push(steps),
      done: (a) => answers.push(a),
    }),
    async (url, init) => {
      assert.equal(url, "https://api.anthropic.com/v1/messages");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers["x-api-key"], "sk-ant-api03-x");
      assert.equal(init.headers.Authorization, undefined);
      bodies.push(JSON.parse(init.body));
      return Response.json(
        bodies.length === 1
          ? { content: first, stop_reason: "tool_use" }
          : {
              content: [{ type: "text", text: "Saved" }],
              stop_reason: "end_turn",
            },
      );
    },
  ).ask("Click Save");
  assert.deepEqual(acted, [[click]]);
  assert.deepEqual(answers, ["Saved"]);
  assert.equal(bodies[0].tools[0].name, "desktop");
  assert.deepEqual(bodies[0].thinking, { type: "disabled" });
  assert.equal(bodies[0].messages[0].content.at(-1).source.data, "AA==");
  const [, assistant, user] = bodies[1].messages;
  assert.deepEqual(assistant.content, first);
  assert.equal(user.content[0].type, "tool_result");
  assert.equal(user.content[0].tool_use_id, "toolu_1");
  assert.equal(user.content.at(-1).type, "image");
});

test("Claude never runs a tool call that was cut off", async () => {
  const answers = [];
  await new Claude("k", callbacks({ done: (a) => answers.push(a) }), async () =>
    Response.json({
      stop_reason: "max_tokens",
      content: [
        {
          type: "tool_use",
          id: "t",
          name: "desktop",
          input: { steps: [click] },
        },
      ],
    }),
  ).ask("Click");
  assert.match(answers[0], /Nothing was run/);
});

test("Claude explains key, credit and rate limit errors", async () => {
  const errors = [];
  for (const [status, message] of [
    [401, "bad key"],
    [400, "Your credit balance is too low"],
    [429, "slow down"],
  ])
    await new Claude(
      "k",
      callbacks({ error: (m) => errors.push(m) }),
      async () => Response.json({ error: { message } }, { status }),
    ).ask("Hi there, what is this?");
  assert.match(errors[0], /Check your Claude API key/);
  assert.match(errors[1], /needs more credits/);
  assert.match(errors[2], /rate limit/);
});

test("Claude lists vision models only with a key", async () => {
  assert.deepEqual(await claudeModels("", assert.fail), []);
  const list = await claudeModels("k", async () =>
    Response.json({
      data: [
        { id: "claude-a" },
        { id: "claude-b", capabilities: { image_input: { supported: false } } },
      ],
    }),
  );
  assert.deepEqual(list, [{ id: "claude-a" }]);
});

test("Claude stores API keys but never plan sign-in tokens", () => {
  const prefs = {
    provider: "claude",
    model: "claude-haiku-5-5",
    preferences: "",
    key: "sk-ant-api03-x",
  };
  const config = saveConfig({}, prefs, storage, {});
  assert.equal(readKey("claude", config, storage, {}), prefs.key);
  for (const provider of ["claude", "custom"])
    assert.throws(
      () =>
        saveConfig(
          {},
          {
            ...prefs,
            provider,
            baseUrl: "https://example.com/v1",
            key: "sk-ant-oat01-x",
          },
          storage,
          {},
        ),
      /sign-in token/,
    );
  assert.throws(
    () => saveConfig({}, { ...prefs, key: "sk-x" }, storage, {}),
    /sk-ant-/,
  );
  assert.equal(availableKey({}, { ANTHROPIC_API_KEY: "k" }), "claude");
});
