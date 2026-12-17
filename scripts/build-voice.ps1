# Builds the speech engine for the Windows installer into vendor/voice.
# Both the source revision and the model are pinned and checked.
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
$commit = "d1be6fde11ac6e0407606b4e42fe72d34add8037" # whisper.cpp v1.9.5
$model = "ggml-base-q5_1.bin"
$modelHash = "422F1AE452ADE6F30A004D7E5C6A43195E4433BC370BF23FAC9CC591F01A8898"
$root = Split-Path $PSScriptRoot
$out = Join-Path $root "vendor/voice"
$src = Join-Path $root "vendor/whisper.cpp"
New-Item -ItemType Directory -Force $out | Out-Null

if (-not (Test-Path "$src/.git")) {
  git init -q $src
  git -C $src remote add origin https://github.com/ggml-org/whisper.cpp
}
git -C $src fetch -q --depth 1 origin $commit
git -C $src checkout -q --force $commit

# The speech detector runs tiny jobs. With its default four threads it spends
# seconds waiting for them on a small laptop; one thread takes milliseconds.
$source = "$src/src/whisper.cpp"
$before = "/*.n_thread                = */ 4,"
$text = [IO.File]::ReadAllText($source)
if (-not $text.Contains($before)) { throw "The detector setting has moved." }
[IO.File]::WriteAllText($source, $text.Replace($before, $before.Replace("4", "1")))

# One self-contained program: no extra DLLs and no Visual C++ install needed.
cmake -S $src -B "$src/build" -A x64 `
  -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF `
  -DWHISPER_BUILD_TESTS=OFF -DCMAKE_POLICY_DEFAULT_CMP0091=NEW `
  -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded
cmake --build "$src/build" --config Release --target whisper-server --parallel
Copy-Item "$src/build/bin/Release/whisper-server.exe" $out -Force
# The speech detector is part of the pinned whisper.cpp source.
Copy-Item "$src/models/for-tests-silero-v6.2.0-ggml.bin" "$out/silero-v6.2.0.bin" -Force
Copy-Item "$src/LICENSE" "$out/LICENSE-whisper.cpp.txt" -Force

$file = Join-Path $out $model
if (-not (Test-Path $file)) {
  Invoke-WebRequest "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$model" -OutFile $file
}
$actual = (Get-FileHash $file -Algorithm SHA256).Hash
if ($actual -ne $modelHash) {
  Remove-Item $file
  throw "The speech model doesn't match its expected checksum."
}
Get-ChildItem $out | Format-Table Name, Length
