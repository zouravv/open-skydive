const { conversation } = require("./conversation");
const { Speech, noTranscript } = require("./speech");
const { readMessage, IncompleteResponseError } = require("./chat-stream");
const { instructions } = require("./realtime");
const {
  tool,
  validate,
  maxSteps,
  local,
  sequence,
  LocalCommands,
} = require("./commands");
const {
  clauses,
  same,
  risky,
  harmless,
  stopWords,
  StepStream,
} = require("./early");

// This check only adds a hint to the displayed answer. Some gateways leave
// a closing tool tag and an extra brace after the JSON. Never dispatch it.
function desktopAsText(content) {
  const text = content.trim();
  if (!text.startsWith("{") && !text.startsWith("<tool_call>")) return false;
  try {
    const plan = JSON.parse(
      text.replace(/^<tool_call>/, "").replace(/}}?\s*<\/tool_call>$/, "}"),
    );
    if (Object.keys(plan).length !== 1) return false;
    validate(plan.steps);
    return true;
  } catch {
    return false;
  }
}

// A rejected request can quote the Authorization header, for example when the
// key contains a line break. Match only known causes. Never show the raw error.
function requestFailure(error) {
  if (error?.name === "TimeoutError") return "{provider} timed out. Try again.";
  if (error instanceof IncompleteResponseError)
    return "The response from {provider} ended early. Check your connection.";
  switch (error?.cause?.code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "Could not resolve {provider}. Check your network and DNS.";
    case "ECONNREFUSED":
      return "The {provider} connection was refused. Check your network or proxy settings.";
    case "ENETUNREACH":
    case "EHOSTUNREACH":
    case "ENETDOWN":
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return "Could not reach {provider}. Check your network or proxy settings.";
    case "CERT_NOT_YET_VALID":
    case "CERT_HAS_EXPIRED":
    case "CERT_REVOKED":
    case "CERT_UNTRUSTED":
    case "CERT_REJECTED":
    case "CERT_SIGNATURE_FAILURE":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_GET_ISSUER_CERT":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return "Could not verify the {provider} server certificate. Check your device clock or contact your network administrator.";
    default:
      return "{provider} request failed. Check your network and API key.";
  }
}

// One request, from its first words to its answer. Words can be added while it
// runs, so every change gets a new version and the loop plans again from there.
class Job {
  constructor(text = "") {
    this.turn = new AbortController();
    this.text = text;
    this.added = [];
    this.did = [];
    this.clauses = [];
    this.starts = 0;
    this.version = 0;
    this.final = true;
    this.local = Promise.resolve();
    this.next();
  }
  next() {
    this.changed = new Promise((resolve) => (this.wake = resolve));
  }
  notify() {
    const { wake } = this;
    this.next();
    wake();
  }
  // Drop a plan made from older words. A step already on its way finishes.
  revise() {
    this.version++;
    this.request?.abort();
    this.notify();
  }
  brief() {
    const { text, added, did, final } = this;
    if (final && !added.length && !did.length) return text;
    return [
      final
        ? "Request: " + text
        : "The user is still speaking. Words so far: " +
          text +
          "\nStart now with what these words already make clear. More words may follow and change the task.",
      ...added.map((words) => "The user then added: " + words),
      ...(added.length
        ? [
            "The newest words win. They can extend, correct or replace the task.",
          ]
        : []),
      ...(did.length
        ? [
            "Already done for this request: " +
              did.slice(-12).join(", ") +
              ". Do not repeat it. Continue from the current screen, and go back only where it no longer fits the words.",
          ]
        : []),
    ].join("\n");
  }
}
const describe = ({ action, text, x, y, dy }) =>
  [
    action.replaceAll("_", " "),
    text && JSON.stringify(text.slice(0, 80)),
    x != null && "at " + Math.round(x) + "," + Math.round(y),
    dy && (dy > 0 ? "down" : "up"),
  ]
    .filter(Boolean)
    .join(" ");

class ChatCompletions {
  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.shortcuts ??= new LocalCommands();
    this.key = key;
    this.request = request;
    this.history = [];
    this.hearing = new Set();
    this.rate = this.constructor.rate;
    this.speech = new Speech(
      () => this.heard(),
      (audio, pending) => this.ask(null, audio, pending),
      this.prepare,
      this.rate,
    );
    this.speech.onPause = this.early && ((text) => this.hear(text, true));
  }
  audio(data) {
    this.speech.push(data);
  }
  get working() {
    return this.job && !this.job.turn.signal.aborted ? this.job : null;
  }
  // Someone started talking. Pause a running task until the words are known,
  // so a correction changes it and a cough does not end it.
  heard() {
    this.warm?.();
    if (this.early && (this.working || this.hearing.size)) {
      this.speech.reset();
      this.hold();
    } else this.interrupt();
    this.status("Listening…");
  }
  hold() {
    if (this.held) return;
    this.held = new Promise((resolve) => (this.unhold = resolve));
  }
  resume(force = false) {
    // They started talking again before the last words were handled.
    if (!force && this.held && this.speech.active) return;
    this.unhold?.();
    this.held = this.unhold = null;
  }
  // Words arrive while someone is talking. `paused` means all of them are known
  // and a short silence followed; otherwise only completed clauses count.
  hear(text, paused = false) {
    if (!this.early || this.closed) return;
    if (stopWords(text)) {
      if (this.working?.final) this.halt();
      return;
    }
    if (this.working?.final || this.direct?.(text)) return;
    const parts = clauses(text);
    const ready = paused ? parts : parts.slice(0, -1);
    if (!ready.length) return;
    let job = this.working;
    if (!job) {
      job = this.job = new Job();
      job.final = false;
      this.turn = job.turn;
    }
    job.local = job.local
      .then(() => this.advance(job, ready, text, paused))
      .catch((e) => this.setback(job, e));
  }
  async advance(job, ready, text, paused) {
    const stopped = () => job.turn.signal.aborted || job.final;
    if (stopped()) return;
    // Built-in commands need no model. Run the harmless ones immediately.
    while (!job.model && job.clauses.length < ready.length) {
      const part = ready[job.clauses.length];
      const last = job.clauses.length === ready.length - 1;
      const step = local(part, this.language, undefined, job.last);
      if (!step || !harmless(step) || (this.free && !this.free(step))) break;
      // The last clause can still grow: "scroll down" → "scroll down a little".
      if (paused && last && step.action !== "open") return;
      job.clauses.push(part);
      await this.perform(job, step, true);
      if (stopped()) return;
    }
    const rest = ready.slice(job.clauses.length);
    if (!rest.length) return;
    // A built-in command only waits for the end of the sentence.
    if (!job.model && sequence(rest, this.language)) return;
    const words = paused ? text : ready.join(", then ");
    if (same(words, job.text) || job.starts >= 4) return;
    job.starts++;
    job.text = words;
    job.settled = !paused;
    if (job.model) job.revise();
    else this.work(job);
  }
  async perform(job, step, localOnly) {
    const result = await (localOnly
      ? this.act(validate([step]), true)
      : this.act([step]));
    job.did.push(describe(step));
    if (localOnly) job.last = step;
    return result;
  }
  // An early attempt is only a head start. Ask again once the sentence is done.
  setback(job, error) {
    if (job.turn.signal.aborted) return;
    if (job.final) return this.fail(this.reason(error));
    job.model = false;
    job.text = "";
    job.starts = 4;
  }
  halt() {
    this.turn?.abort();
    this.job = null;
    this.resume(true);
    this.cancel();
    this.done(this.tr?.("Stopped") ?? "Stopped");
  }
  // Change the running task. Returns false when there is nothing to change.
  amend(text) {
    const job = this.early && this.working;
    if (!job?.final || this.closed) return false;
    if (stopWords(text)) this.halt();
    else {
      job.added.push(text);
      job.revise();
      this.resume();
    }
    return true;
  }
  // The sentence is complete. Keep an early start that already fits, correct
  // one that doesn't, or add new words to a task that is running.
  async join(job, text) {
    await job.local;
    if (job.turn.signal.aborted) return true;
    if (this.working !== job) return false;
    if (job.final) {
      job.added.push(text);
      job.revise();
      this.resume();
      return true;
    }
    if (this.direct?.(text)) {
      job.turn.abort();
      this.job = null;
      this.cancel();
      return false;
    }
    const parts = clauses(text);
    const fits = job.clauses.every((part, i) => same(part, parts[i] ?? ""));
    const rest = fits ? parts.slice(job.clauses.length) : parts;
    const said = job.text;
    job.final = true;
    job.text = text;
    if (job.model) {
      // Clauses are joined differently, so compare their words.
      if (same(said, text) || same(said, parts.join(", then "))) job.notify();
      else job.revise();
      return true;
    }
    const steps = fits && sequence(rest, this.language);
    if (fits && !rest.length) this.complete(job, "Done · " + text);
    else if (steps) {
      for (const step of steps) {
        await this.perform(job, step, true);
        if (job.turn.signal.aborted) return true;
      }
      this.shortcuts.completed(steps.at(-1));
      this.complete(job, "Done · " + text);
    } else await this.work(job);
    return true;
  }
  complete(job, message) {
    if (this.job === job) this.job = null;
    this.resume();
    this.done(message);
  }
  async ask(text, audio, pending) {
    if (this.closed) return;
    const spoken = audio && this.speech.recognize;
    const listening = pending?.controller ?? new AbortController();
    const { signal } = listening;
    // Words said in quick succession belong together, so keep their order.
    const earlier = this.earlier;
    if (!(spoken && this.early && (this.working || this.hearing.size))) {
      this.turn?.abort();
      this.job = null;
      this.turn = listening;
    }
    try {
      if (spoken) {
        this.hearing.add(listening);
        if (!this.working) {
          this.arm();
          this.status("Transcribing locally…");
        }
        const transcript = this.speech.transcript(audio, signal, pending);
        this.earlier = transcript.catch(() => {});
        text = await transcript;
        if (this.early) await earlier;
        this.hearing.delete(listening);
        if (signal.aborted) return;
        const job = this.early && this.working;
        if (!text) {
          if (!job) return noTranscript(this);
          // Noise while working, or a sentence whose start is all we heard.
          this.resume();
          if (!job.final)
            await this.join(job, job.text || job.clauses.join(" and "));
          return;
        }
        this.partial?.(text);
        if (this.early && stopWords(text)) return this.halt();
        if (job && (await this.join(job, text))) return;
        this.resume();
        this.turn = listening;
        const workflow = this.workflow?.(text);
        if (workflow) {
          const result = await workflow;
          if (!signal.aborted) this.done(result);
          return;
        }
        const step = this.shortcuts.match(text, this.language);
        const numbered = this.numbers?.(text);
        if (numbered) {
          const result = await numbered;
          if (!signal.aborted) this.done(result);
          return;
        }
        const steps = step ? [step] : sequence(clauses(text), this.language);
        if (steps) {
          const result = await this.act(validate(steps), true);
          if (signal.aborted) return;
          this.shortcuts.completed(steps.at(-1));
          this.done(result || "Done · " + text);
          return;
        }
        if (this.point && (await this.point(text))) {
          if (!signal.aborted) this.done("Marked");
          return;
        }
        if (signal.aborted) return;
        audio = null;
      }
    } catch (e) {
      this.hearing.delete(listening);
      if (signal.aborted) return;
      return this.fail(this.reason(e));
    }
    const job = (this.job = new Job(text));
    job.turn = listening;
    await this.work(job, audio);
  }
  // Before the sentence ends, only run steps that are easy to undo, or that a
  // finished instruction asked for and nobody wants to approve first.
  mayStart(job, step) {
    if (job.final) return true;
    if (this.free && !this.free(step)) return false;
    return harmless(step) || (job.settled && !!this.free && !risky(job.text));
  }
  // Run steps in order as they arrive. Stops when the words change.
  performer(job, version) {
    const state = { count: 0, results: [], tail: Promise.resolve() };
    const stale = () =>
      state.stop || job.turn.signal.aborted || job.version !== version;
    state.add = (step) => {
      state.count++;
      state.tail = state.tail.then(async () => {
        while (!stale() && (this.held || !this.mayStart(job, step)))
          await Promise.race([job.changed, this.held].filter(Boolean));
        if (stale()) return;
        try {
          const [valid] = validate([step]);
          const result = await this.perform(job, valid);
          if (result) state.results.push(result);
          state.stop = this.stuck?.();
          if (state.stop) state.skipped = true;
        } catch (error) {
          state.error = error;
          state.stop = true;
        }
      });
    };
    return state;
  }
  async work(job, audio) {
    const { turn } = job;
    const { label } = this.constructor;
    const endpoint = this.constructor.endpoint ?? this.endpoint;
    job.model = true;
    const seen = new Set();
    let version, messages, dialogue, prompt, finished;
    try {
      for (let i = 0; i < 20; i++) {
        const opening = version !== job.version;
        if (opening) {
          version = job.version;
          finished = job.final;
          const brief = audio || job.brief();
          dialogue =
            !audio &&
            job.final &&
            brief === job.text &&
            conversation(job.text, this.history, this.preferences);
          messages = dialogue || [
            { role: "system", content: instructions + "\n" + this.preferences },
            ...this.history,
          ];
          prompt = audio
            ? {
                type: "input_audio",
                input_audio: { format: "wav", data: audio.split(",")[1] },
              }
            : { type: "text", text: brief };
        }
        this.arm();
        if (!dialogue) {
          this.status("Looking…");
          const url = await this.frame();
          if (turn.signal.aborted) return;
          const hint = this.observe && (await this.observe(url));
          if (turn.signal.aborted) return;
          if (version !== job.version) continue;
          let update = "Updated screen after your actions.";
          if (!finished && job.final) {
            finished = true;
            update += " The user finished speaking: " + job.text;
          }
          const content = [
            opening ? prompt : { type: "text", text: update },
            ...(hint ? [{ type: "text", text: hint }] : []),
            { type: "image_url", image_url: { url } },
          ];
          messages.push({ role: "user", content });
        }
        this.status("Thinking…");
        job.request = new AbortController();
        const requestSignal = AbortSignal.any([
          turn.signal,
          job.request.signal,
          AbortSignal.timeout(90000),
        ]);
        const performer = this.performer(job, version);
        const stream = new StepStream();
        // Each finished step runs while the rest of the reply is written.
        this.onArguments = (text) => {
          if (dialogue || requestSignal.aborted) return;
          for (const step of stream.push(text))
            if (performer.count < maxSteps) performer.add(step);
        };
        let message;
        try {
          const res = await this.request(endpoint, {
            method: "POST",
            redirect: "error",
            signal: requestSignal,
            headers: {
              ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
              "Content-Type": "application/json",
              ...this.constructor.headers,
            },
            body: JSON.stringify({
              model: this.model,
              ...(this.constructor.stream ? { stream: true } : {}),
              messages,
              tools: dialogue
                ? undefined
                : [
                    {
                      type: "function",
                      function: {
                        name: tool.name,
                        description: tool.description,
                        parameters: tool.parameters,
                      },
                    },
                  ],
              ...this.options?.(),
            }),
          }).catch((e) => {
            if (e instanceof IncompleteResponseError) throw e;
            throw Error(this.failure(e));
          });
          if (!res.ok)
            throw Error(
              {
                401: "Check your " + label + " API key.",
                402: label + " needs more credits.",
                429: label + " rate limit reached. Try again shortly.",
              }[res.status] ||
                label +
                  " returned " +
                  res.status +
                  ". Check model availability.",
            );
          message = await readMessage(
            res,
            requestSignal,
            (partial) => {
              if (!turn.signal.aborted) this.status(partial);
            },
            label,
            (text) => this.onArguments(text),
          );
        } catch (error) {
          await performer.tail;
          if (turn.signal.aborted) return;
          if (version !== job.version) continue;
          throw performer.error ?? error;
        }
        if (turn.signal.aborted) return;
        if (!message) throw Error("No response from " + label + ".");
        if (!message.tool_calls?.length) {
          if (typeof message.content !== "string" || !message.content.trim())
            throw Error("No answer from this model.");
          // The answer stands only if no more words changed the request.
          while (
            !turn.signal.aborted &&
            version === job.version &&
            (!job.final || this.held)
          )
            await Promise.race([job.changed, this.held].filter(Boolean));
          if (turn.signal.aborted) return;
          if (version !== job.version) continue;
          this.history = [
            ...this.history,
            {
              role: "user",
              content:
                [job.text, ...job.added].filter(Boolean).join("\n") ||
                "Previous spoken request",
            },
            { role: "assistant", content: message.content },
          ].slice(-8);
          let answer = message.content;
          if (!dialogue && desktopAsText(answer)) {
            const hint =
              "These steps came back as text and didn’t run. Choose a model that supports native tool calls.";
            answer += "\n\n" + (this.tr?.(hint) ?? hint);
          }
          this.complete(job, answer);
          return;
        }
        if (
          dialogue ||
          message.tool_calls.length !== 1 ||
          !message.tool_calls[0]?.id ||
          message.tool_calls[0].function?.name !== tool.name
        )
          throw Error("Unsupported tool request.");
        const call = message.tool_calls[0];
        if (typeof call.id !== "string" || seen.has(call.id))
          throw Error("Paused · Duplicate tool request.");
        seen.add(call.id);
        let parsed;
        try {
          parsed = JSON.parse(call.function.arguments);
        } catch {
          throw Error("Invalid tool arguments from " + label + ".");
        }
        const steps = validate(parsed?.steps);
        let result;
        if (!performer.count && job.final && !this.held) {
          result = await this.act(steps);
          job.did.push(...steps.map(describe));
        } else {
          for (const step of steps.slice(performer.count)) performer.add(step);
          await performer.tail;
          if (turn.signal.aborted) return;
          if (performer.error) throw performer.error;
          result = [...new Set(performer.results)].join(" ");
        }
        if (turn.signal.aborted) return;
        if (version !== job.version) continue;
        if (messages.at(-1).content.splice) messages.at(-1).content.splice(1);
        messages.push(message, {
          role: "tool",
          tool_call_id: call.id,
          content: result || "Executed",
        });
      }
      throw Error("Paused after 20 steps.");
    } catch (e) {
      if (turn.signal.aborted) return;
      this.setback(job, e);
    }
  }
  reason(e) {
    return e?.name === "TimeoutError" || e instanceof IncompleteResponseError
      ? this.failure(e)
      : e.message;
  }
  failure(error) {
    const text = requestFailure(error);
    const values = { provider: this.constructor.label };
    return (
      this.tr?.(text, values) ?? text.replace("{provider}", values.provider)
    );
  }
  interrupt() {
    this.turn?.abort();
    for (const ear of this.hearing) ear.abort();
    this.hearing.clear();
    this.job = null;
    this.resume(true);
    this.speech.reset();
    this.cancel();
  }
  close() {
    this.closed = true;
    this.turn?.abort();
    for (const ear of this.hearing) ear.abort();
    this.hearing.clear();
    this.job = null;
    this.resume(true);
    this.speech.reset();
    this.history = [];
  }
  fail(message) {
    if (this.closed) return;
    this.close();
    this.error(message);
  }
}
module.exports = ChatCompletions;
