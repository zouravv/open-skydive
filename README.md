<img src="assets/icon.png" width="88" alt="OpenSkydive logo">

# OpenSkydive

Talk to your computer and it clicks, types and opens apps for you. OpenSkydive is an open source alternative to OpenAI Skydive, and it works with Claude, Gemini, ChatGPT or a model on your own computer.

<img src="docs/images/voice.png" width="480" alt="The Voice page, showing that voice is ready">

> **Early version.** OpenSkydive clicks and types in real apps. Keep approvals on, close private windows and try it with unimportant files first.

## Install on Windows

1. Download `OpenSkydive-…-Setup.exe` and open it. It installs for your account only.
2. Choose a connection and add your key.
3. Press the microphone and say "scroll down".

Voice is included. Your speech is turned into text on your computer, so there is nothing else to set up.

OpenSkydive starts before you finish. Say “open YouTube and play some lofi” and YouTube opens while you are still talking. Keep talking to change or add to a task, or say “stop”.

The installer isn't code signed yet, so Windows may warn you. If Smart App Control blocks it, leave that protection on and run from source instead.

## Run from source

Install [Node.js](https://nodejs.org) 22.13 or newer, download this repository and double-click `start.cmd`. On macOS or Linux, run `npm ci` and then `npm start`. Linux needs a few [desktop tools](docs/linux.md). Voice from source needs [one extra step](docs/local.md#add-voice-with-whisper).

## Connect a model

| Connection | What you need |
| --- | --- |
| Claude API | [Claude API key](https://platform.claude.com/settings/keys) |
| ChatGPT subscription | Codex CLI, signed in with ChatGPT |
| Gemini Live | [Google AI Studio key](https://aistudio.google.com/apikey) |
| OpenAI API | OpenAI API key |
| OpenRouter, TrustedRouter, Vercel, DeepSeek | A key from that service |
| OpenAI-compatible API | Base URL and model ID |
| Ollama or MonstarX Studio | [A local vision model](docs/local.md) |

## Use it

Press <kbd>Ctrl</kbd> + <kbd>Space</kbd> to open the bar and <kbd>Esc</kbd> to stop.

- `open chrome`, `scroll down` and `type hello` work without a model.
- `What's on my screen?` asks your model.
- `Click the Search box` asks you before it clicks.

[All built-in commands](docs/commands.md) · [Command line](docs/cli.md)

## Privacy

Hosted models receive your request as text, plus a screenshot of your main screen. Gemini Live and OpenAI API also receive your microphone, and Gemini Live receives your screen the whole time it is listening. Ollama and MonstarX Studio keep screenshots on your computer. More in [SECURITY.md](SECURITY.md).

## License

MIT. Copyright notices are in [LICENSE](LICENSE). The installer includes [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) and the typeface [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/) (OFL).

OpenSkydive is independent and isn't affiliated with OpenAI, Anthropic or Google. Skydive and ChatGPT are OpenAI products.
