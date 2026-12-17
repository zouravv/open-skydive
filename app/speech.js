const { hasBundledVoice } = require("./local-services");
const { unfinished } = require("./early");
// The renderer sends 20 ms mono PCM16 blocks at the provider’s native rate.
function wave(data, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write("RIFF");
  h.writeUInt32LE(data.length + 36, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return "data:audio/wav;base64," + Buffer.concat([h, data]).toString("base64");
}
function isLoud(data) {
  let power = 0;
  for (let i = 0; i < data.length; i += 2) power += data.readInt16LE(i) ** 2;
  return power > (data.length / 2) * 380 ** 2;
}
function noTranscript(client) {
  // Clear any provisional words so they don't look like an accepted command.
  client.partial?.("");
  const message = "Whisper didn’t recognize a command. Try again or type it.";
  client.done(client.tr?.(message) ?? message);
}
class Speech {
  constructor(start, submit, prepare, rate = 24000) {
    this.rate = rate;
    this.pauseBlocks = this.limit = 18;
    this.prepare = prepare;
    this.start = start;
    this.submit = submit;
    this.reset();
  }
  // The built-in engine is private to this app, so it can show words while
  // someone is still talking and allow a natural pause inside a sentence.
  useLocalTranscription(recognize, onPartial, smooth = hasBundledVoice()) {
    this.smooth = smooth;
    this.pauseBlocks = this.limit = smooth ? 35 : 13;
    this.recognize = recognize;
    this.onPartial = onPartial;
  }
  discardTranscript() {
    this.pending?.controller.abort();
    this.pending = null;
    this.limit = this.pauseBlocks;
  }
  // The words are known before the pause is over. Let a task start on them,
  // and wait less when the sentence sounds complete or longer when it doesn't.
  paused(pending, text) {
    if (this.pending !== pending || !text?.trim() || !this.onPause) return;
    if (this.smooth) this.limit = unfinished(text) ? 60 : 25;
    this.onPause(text.trim());
  }
  discardPartial() {
    this.partialRequest?.controller.abort();
    this.partialRequest = null;
  }
  startPartial() {
    if (
      !this.onPartial ||
      this.parts.length < 12 ||
      this.parts.length > this.longest
    )
      return;
    const controller = new AbortController();
    const request = { controller, length: this.parts.length };
    this.partialRequest = request;
    request.result = this.recognize(
      wave(Buffer.concat(this.parts), this.rate),
      controller.signal,
      true,
    );
    request.result
      .then((text) => {
        if (this.partialRequest !== request || !text?.trim()) return;
        this.onPartial(text.trim());
        // Nothing was said since this clip, so these are all the words.
        if (this.covers(request) && this.quiet >= 6)
          this.onPause?.(text.trim());
      })
      .catch(() => {})
      .finally(() => {
        if (this.partialRequest === request) this.partialRequest = null;
      });
  }
  covers(request) {
    return !!request && request.length >= this.spoken;
  }
  async transcript(audio, signal, pending) {
    if (pending) {
      const text = await pending.result;
      signal.throwIfAborted();
      if (pending.timeout) throw pending.timeout;
      if (text) return text;
    }
    return this.recognize(audio, signal);
  }
  reset() {
    this.discardTranscript();
    this.discardPartial();
    this.partialBlocks = 0;
    this.attempts = 0;
    this.parts = [];
    this.spoken = 0;
    this.loud = 0;
    this.quiet = 0;
    this.active = false;
  }
  push(bytes) {
    const data = Buffer.from(bytes);
    if (data.length !== this.rate / 25) return;
    const loud = isLoud(data);
    this.parts.push(data);
    if (!this.active) {
      if (this.parts.length > 14) this.parts.shift();
      this.loud = loud ? this.loud + 1 : 0;
      if (this.loud >= 4) {
        const prefix = this.parts;
        this.start();
        this.parts = prefix;
        this.active = true;
        this.partialBlocks = 0;
      }
    } else {
      if (loud && this.pending) this.discardTranscript();
      if (!loud && !this.smooth) this.discardPartial();
      if ((loud || (this.smooth && this.quiet < 6)) && !this.partialRequest) {
        this.partialBlocks++;
        if (this.partialBlocks >= 15) {
          this.partialBlocks = 0;
          this.startPartial();
        }
      }
      this.quiet = loud ? 0 : this.quiet + 1;
      if (loud) this.spoken = this.parts.length;
      // Hide the bar while waiting for the end of speech. The screenshot itself
      // is still acquired at submission so a resumed sentence gets a fresh view.
      if (this.quiet === 6 + (this.smooth ? 0 : this.pauseBlocks - 13)) {
        this.prepare?.();
        // Keep a live transcript that already has the last word. For a short
        // clip it is also the final one.
        const complete = this.smooth && this.covers(this.partialRequest);
        const reuse =
          complete && this.parts.length <= 150 ? this.partialRequest : null;
        if (!complete) this.discardPartial();
        // Only Whisper can start early. Keep every action, screenshot and
        // remote request behind the normal end-of-speech boundary.
        // Limit repeat work on the local server during longer dictation.
        if (
          this.recognize &&
          this.parts.length <= this.longest &&
          this.attempts < (this.smooth ? 4 : 2)
        ) {
          this.attempts++;
          const controller = reuse?.controller ?? new AbortController();
          // The pause owns it now, so ending the clip must not cancel it.
          if (reuse) this.partialRequest = null;
          const clip = wave(Buffer.concat(this.parts), this.rate);
          // A timed-out clip already used the full Whisper budget. Report it
          // only if this pause ends the sentence. Other failures can retry.
          const pending = { controller };
          pending.result = (
            reuse?.result ?? this.recognize(clip, controller.signal)
          ).catch((error) => {
            if (error?.cause?.name === "TimeoutError") pending.timeout = error;
          });
          this.pending = pending;
          pending.result.then((text) => this.paused(pending, text));
        }
      }
      if (
        (this.quiet >= this.limit && !this.held) ||
        this.parts.length >= 1500
      ) {
        this.finish();
      }
    }
  }
  // Submit what was said so far. Nothing happens between commands.
  finish() {
    if (!this.active) return false;
    // The submitted turn now owns cancellation of the local request.
    const pending = this.pending;
    this.pending = null;
    const audio = wave(Buffer.concat(this.parts), this.rate);
    this.reset();
    this.submit(audio, pending);
    return true;
  }
  get longest() {
    return this.smooth ? 450 : 150;
  }
}
module.exports = { Speech, wave, isLoud, noTranscript };
