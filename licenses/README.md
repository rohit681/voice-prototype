# Third-party components

| Component | Files | Licence | Source |
|---|---|---|---|
| sherpa-onnx 2.0.4 (WebAssembly build; loader patched for browsers; engine starting memory lowered from 512 MB to 64 MB with `tools/wasm-memory.js`) | `lib/` | Apache-2.0 (`APACHE-2.0.txt`) | https://github.com/k2-fsa/sherpa-onnx |
| Moonshine Tiny English model | `models/encoder_model.ort`, `models/decoder_model_merged.ort`, `models/tokens.txt` | MIT (`MOONSHINE-LICENSE.txt`) | https://github.com/moonshine-ai/moonshine |
| Silero VAD | `models/silero_vad.onnx` | MIT (`SILERO-VAD-MIT.txt`) | https://github.com/snakers4/silero-vad |
| Kokoro-82M (generated the `audio/kokoro_*` clips) | `audio/kokoro_*` | Apache-2.0 (`APACHE-2.0.txt`) | https://huggingface.co/hexgrad/Kokoro-82M |
| Chatterbox (generated the `audio/chatterbox_*` clips; output carries an inaudible PerTh watermark) | `audio/chatterbox_*` | MIT | https://github.com/resemble-ai/chatterbox |
