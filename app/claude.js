const { WhisperGateway } = require("./vercel");
const { validModel } = require("./providers");

const base = "https://api.anthropic.com/v1";
const headers = (key) => ({
  "x-api-key": key,
  "anthropic-version": "2023-06-01",
});

async function claudeModels(key, request = fetch) {
  if (!key) return [];
  const response = await request(base + "/models?limit=100", {
    headers: headers(key),
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Claude model list unavailable.");
  const { data } = await response.json();
  return data
    .filter(
      (m) =>
        validModel("claude", m?.id) &&
        m.capabilities?.image_input?.supported !== false,
    )
    .map(({ id }) => ({ id }));
}

// Desktop actions need quick replies, so ask for the least thinking each model
// accepts. An unsupported value returns a 400, so leave unknown models alone.
function speed(model) {
  const effort = { output_config: { effort: "low" } };
  if (/^claude-haiku-5-5/.test(model))
    return { thinking: { type: "disabled" }, ...effort };
  if (/^claude-sonnet-5-5/.test(model))
    return { thinking: { type: "between_tools" }, ...effort };
  if (/^claude-(?:opus|fable)-5/.test(model)) return effort;
  return {};
}

function image(url) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(url);
  if (!match) throw Error("Missing screen image.");
  return {
    type: "image",
    source: { type: "base64", media_type: match[1], data: match[2] },
  };
}
function blocks(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.map((part) =>
    part.type === "image_url"
      ? image(part.image_url.url)
      : { type: "text", text: part.text },
  );
}

// ChatCompletions owns the action loop. Translate only the wire format here.
// Replay Claude's own blocks for a tool call because thinking is signed.
function toClaude(body, replies = new Map()) {
  const system = [];
  const messages = [];
  const add = (role, content) => {
    if (messages.at(-1)?.role === role)
      messages.at(-1).content.push(...content);
    else messages.push({ role, content: [...content] });
  };
  for (const m of body.messages) {
    if (m.role === "system") system.push(m.content);
    else if (m.role === "tool")
      add("user", [
        {
          type: "tool_result",
          tool_use_id: m.tool_call_id,
          content: m.content,
        },
      ]);
    else if (m.tool_calls)
      add(
        "assistant",
        replies.get(m.tool_calls[0].id) ??
          m.tool_calls.map((call) => ({
            type: "tool_use",
            id: call.id,
            name: call.function.name,
            input: JSON.parse(call.function.arguments),
          })),
      );
    else add(m.role, blocks(m.content));
  }
  return {
    model: body.model,
    max_tokens: 8192,
    system: system.join("\n"),
    messages,
    ...(body.tools
      ? {
          tools: body.tools.map(({ function: f }) => ({
            name: f.name,
            description: f.description,
            input_schema: f.parameters,
          })),
          tool_choice: { type: "auto", disable_parallel_tool_use: true },
        }
      : {}),
    ...speed(body.model),
  };
}

class Claude extends WhisperGateway {
  static label = "Claude";
  static endpoint = base + "/messages";

  constructor(key, options, request = fetch) {
    const replies = new Map();
    super(key, options, async (url, init) => {
      if (url !== Claude.endpoint) return request(url, init);
      const res = await request(url, {
        ...init,
        headers: { ...headers(key), "Content-Type": "application/json" },
        body: JSON.stringify(toClaude(JSON.parse(init.body), replies)),
      });
      if (!res.ok) {
        // Claude reports an empty balance as a 400. Show the useful cause.
        const error = await res.json?.().catch(() => null);
        return /credit balance/i.test(error?.error?.message)
          ? { ok: false, status: 402 }
          : res;
      }
      const reply = await res.json();
      if (!Array.isArray(reply?.content))
        throw Error("Invalid Claude response.");
      // Never act on a tool call that was cut off or declined.
      const complete = ["end_turn", "tool_use", "stop_sequence"].includes(
        reply.stop_reason,
      );
      const calls = complete
        ? reply.content.filter((b) => b.type === "tool_use")
        : [];
      if (calls.length) {
        replies.clear();
        replies.set(calls[0].id, reply.content);
      }
      const text = reply.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      const content = complete
        ? text
        : reply.stop_reason === "refusal"
          ? "Claude declined this request."
          : "Claude stopped before finishing its reply. Nothing was run.";
      return Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: content || null,
              ...(calls.length
                ? {
                    tool_calls: calls.map((b) => ({
                      id: b.id,
                      type: "function",
                      function: {
                        name: b.name,
                        arguments: JSON.stringify(b.input),
                      },
                    })),
                  }
                : {}),
            },
          },
        ],
      });
    });
  }
}
module.exports = { Claude, claudeModels, toClaude, blocks };
