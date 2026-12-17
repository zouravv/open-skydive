// Decide what can start while someone is still talking. A clause counts as
// finished only when another instruction follows it, because "open Chrome"
// can still become "open Chrome settings" until then.
const verbs =
  "open|launch|start|go|search|find|look|play|pause|scroll|click|double|right|press|type|write|close|switch|show|turn|make|create|copy|paste|select|delete|send|put|take|set|zoom|add|move|drag|check|read|tell|reply|save|download|navigate|visit|watch|skip|mute|then|also";
const boundary = new RegExp(
  "(?:\\s*[,;.!?]+)?\\s+(?:and then|and also|after that|then|and)\\s+" +
    "(?=(?:please\\s+)?(?:" +
    verbs +
    ")\\b)" +
    "|,\\s+(?=(?:" +
    verbs +
    ")\\b)|[.;!?]+\\s+(?=\\S)",
  "i",
);
function clauses(text) {
  return text
    .trim()
    .split(boundary)
    .map((part) => part.replace(/[\s,;.!?]+$/, "").trim())
    .filter(Boolean);
}
const plain = (text) =>
  text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const same = (a, b) => plain(a) === plain(b);

// These words describe something that cannot be taken back. Their steps wait
// until the whole sentence is known.
const risky = (text) =>
  /\b(?:send|submit|post|publish|delete|remove|erase|clear|empty|uninstall|buy|order|purchase|pay|book|reply|share|upload|transfer|sign|confirm|accept|agree|call|log ?out)\b/i.test(
    text,
  );
// Moving around is easy to undo. Anything else waits or needs a finished clause.
const harmless = (step) =>
  ["open", "scroll", "move", "wait", "label", "box", "line"].includes(
    step.action,
  ) ||
  (step.action === "press" &&
    /^(?:primary\+[tlf]|ctrl\+(?:shift\+)?tab|pageup|pagedown)$/i.test(
      step.text,
    ));

const stopWords = (text) =>
  /^(?:(?:no|okay|ok|please|hey)\s+)*(?:stop|cancel|never ?mind|forget it|hold on|wait|abort)(?:\s+(?:it|that|this|now|please|stop|working|everything))*$/.test(
    plain(text),
  );
// "Open Chrome and…" is going to continue. Give it more time.
const unfinished = (text) =>
  /(?:\b(?:and|then|to|the|a|an|for|with|of|or|my|from|but|because|called|um|uh|also)|,|…|\.{3})$/i.test(
    text.trim().replace(/(?<!\.)\.$/, ""),
  );

// Read finished step objects out of a JSON reply that is still being written.
// Only the top-level "steps" list counts, never text that looks like one.
class StepStream {
  constructor() {
    this.at = 0;
    this.depth = 0;
    this.string = false;
    this.escaped = false;
    this.last = "";
    this.from = 0;
    this.list = false;
    this.step = -1;
  }
  // `text` is the whole reply so far. Returns the newly finished steps.
  push(text) {
    const found = [];
    for (; this.at < text.length; this.at++) {
      const c = text[this.at];
      if (this.string) {
        if (this.escaped) this.escaped = false;
        else if (c === "\\") this.escaped = true;
        else if (c === '"') {
          this.string = false;
          this.last = text.slice(this.from, this.at);
        }
        continue;
      }
      if (c === '"' && this.depth) {
        this.string = true;
        this.from = this.at + 1;
      } else if (c === ":" && this.depth === 1) this.key = this.last;
      else if (c === "{" || c === "[") {
        this.depth++;
        if (c === "[" && this.depth === 2 && this.key === "steps")
          this.list = true;
        if (c === "{" && this.depth === 3 && this.list) this.step = this.at;
      } else if (c === "}" || c === "]") {
        if (c === "}" && this.depth === 3 && this.list && this.step >= 0) {
          found.push(JSON.parse(text.slice(this.step, this.at + 1)));
          this.step = -1;
        }
        if (c === "]" && this.depth === 2) this.list = false;
        this.depth--;
      }
    }
    return found;
  }
}

module.exports = {
  clauses,
  plain,
  same,
  risky,
  harmless,
  stopWords,
  unfinished,
  StepStream,
};
