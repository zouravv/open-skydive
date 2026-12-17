const { WhisperGateway } = require("./vercel");
const { validModel } = require("./providers");
const { events, IncompleteResponseError } = require("./chat-stream");
const { tool } = require("./commands");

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
    ...(body.stream ? { stream: true } : {}),
    ...(body.tools
      ? {
          tools: body.tools.map(({ function: f }) => ({
            // Send each step as it is written instead of the finished list.
            ...(body.stream ? { eager_input_streaming: true } : {}),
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

// Rebuild the reply from its stream and report steps while they are written.
async function readClaude(res, signal, onArguments, onText) {
  if (!/^\s*text\/event-stream/i.test(res.headers?.get?.("content-type") ?? ""))
    return res.json();
  const content = [];
  const inputs = [];
  let stop;
  for await (const event of events(res.body, signal)) {
    if (event.type === "error" || event.error)
      throw Error("The model stream failed.");
    if (event.type === "content_block_start") {
      content[event.index] = { ...event.content_block };
      inputs[event.index] = "";
    } else if (event.type === "content_block_delta") {
      const { delta, index } = event;
      const block = content[index];
      if (!block) throw Error("Invalid Claude response.");
      if (delta.type === "text_delta") {
        block.text += delta.text;
        onText?.(block.text);
      } else if (delta.type === "thinking_delta")
        block.thinking = (block.thinking ?? "") + delta.thinking;
      else if (delta.type === "signature_delta")
        block.signature = delta.signature;
      else if (delta.type === "input_json_delta") {
        inputs[index] += delta.partial_json;
        if (block.name === tool.name) onArguments?.(inputs[index]);
      }
    } else if (event.type === "message_delta")
      stop = event.delta?.stop_reason ?? stop;
    else if (event.type === "message_stop") break;
  }
  if (!stop) throw new IncompleteResponseError("The reply ended early.");
  for (const [i, block] of content.entries())
    if (block?.type === "tool_use" && stop === "tool_use")
      try {
        block.input = JSON.parse(inputs[i] || "{}");
      } catch {
        throw Error("Invalid tool arguments from Claude.");
      }
  return { content: content.filter(Boolean), stop_reason: stop };
}

class Claude extends WhisperGateway {
  static stream = true;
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
      const reply = await readClaude(
        res,
        init.signal,
        (text) => this.onArguments?.(text),
        (text) => {
          if (!init.signal?.aborted) this.status?.(text);
        },
      );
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
  // Open the connection while someone is still talking.
  warm() {
    if (Date.now() - (this.warmed ?? 0) < 4000) return;
    this.warmed = Date.now();
    this.request(base + "/models?limit=1", {
      headers: headers(this.key),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    })
      .then((res) => res.text?.())
      .catch(() => {});
  }
}
module.exports = { Claude, claudeModels, toClaude, blocks };
