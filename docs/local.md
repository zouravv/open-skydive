# Run models on your own computer

A local model keeps your requests and screenshots on your computer. It's free to use, but less capable than a hosted model.

## Ollama

1. Install [Ollama](https://ollama.com/download), turn off its cloud features and start it.
2. Run `ollama pull qwen3-vl:2b-instruct`.
3. In OpenSkydive, open **Settings → Model**, choose **Ollama**, pick the model and save.
4. Try `point to the Save button`. This draws a label and never clicks.

Try `qwen3-vl:4b-instruct` if the smaller model misunderstands you. Text-only and cloud models aren't accepted.

## MonstarX Studio

Load a model that accepts pictures and keep its local API on port `8080`. In OpenSkydive choose **MonstarX Studio** and refresh the list.

## Add voice with Whisper

The Windows installer already includes voice. You only need this section if you run OpenSkydive from source or use macOS or Linux.

1. Build `whisper-server` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and download a multilingual model, such as `ggml-base-q5_1.bin`.
2. Start it on this computer:

   ```sh
   whisper-server --host 127.0.0.1 --port 8178 --model ggml-base-q5_1.bin
   ```

3. Open **Settings → Voice** and check that voice is ready.

On Windows with Visual Studio's C++ tools and CMake, `npm run voice` builds the same engine the installer uses.

## Change a port

| Service | Default | Setting |
| --- | --- | --- |
| Ollama | `127.0.0.1:11434` | `OPEN_SKYDIVE_OLLAMA_PORT` |
| MonstarX Studio | `127.0.0.1:8080` | `OPEN_SKYDIVE_STUDIO_PORT` |
| Whisper | `127.0.0.1:8178` | `OPEN_SKYDIVE_WHISPER_PORT` |
| MiniCPM | `127.0.0.1:9060` | `OPEN_SKYDIVE_MINICPM_PORT` |

Setting the Whisper port also makes OpenSkydive use your server instead of its built-in voice.
