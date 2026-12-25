# Learning buddy: voice prototype

An in-app voice helper for a kids' learning app (content and games for ages 2–8, with a step-by-step
learning path). Kids and grown-ups both talk to it.

Flow: Silero VAD -> Moonshine Tiny (quantized) -> rule-based intents -> saved audio reply -> app action.
Speech runs on the device through sherpa-onnx (WebAssembly). No speech server or paid API.

## Run on a computer
1. Run `python3 start.py` in this folder (Windows: `py start.py`).
2. Open http://localhost:8000 in Chrome or Edge, tap the mic and allow access.

## Run on an Android phone
Browsers allow the microphone only on localhost or https.
1. Turn on USB debugging and connect the phone to the computer.
2. With `start.py` running, run `adb reverse tcp:8000 tcp:8000`.
3. Open http://localhost:8000 in Chrome on the phone. After one full load it also opens with no connection.

## How it behaves
- **Kids**: keep playing, games, stories, songs, videos, topics (animals, numbers, letters, colours, shapes),
  help or a hint, "too easy", stars and streak, map, call a grown-up, say it again, stop playing.
- **Grown-ups**: progress, screen time, plan and payments, child profiles, offline use, app problems, support.
- **Parental gate**: screen time, plan, profiles and support need a typed multiplication answer first. It is
  never answered by voice, so a child repeating what they hear cannot pass it.
- **Confirmation**: stopping asks "yes or no" first. Saying the same thing again counts as yes.
- **Not understood**: it asks again, then points to the buttons. Two intents with the same score count as not understood.
- **Live replies** (stars, streak, next lesson, progress) use `data/child.json`. If that fails or takes more than
  4 s, the saved reply is used instead.

## Code
| File | Job |
|---|---|
| `src/main.js` | Builds and wires everything; owns the app state |
| `src/engine.js` | Intent matching, conversation state, config validation (pure, portable to Dart) |
| `src/conversation.js` | One turn at a time: reply, gate, action; a new request cancels the old one |
| `src/speaker.js` | Saved clip, or the device voice when there is no clip; cancellable |
| `src/microphone.js`, `src/recorder-worklet.js` | 16 kHz mono capture; releases everything on stop |
| `src/speech-engine.js`, `src/speech-worker.js` | VAD + speech to text off the main thread |
| `src/live-data.js` | Live data with timeout, and safe template filling |
| `src/parental-gate.js` | The grown-ups check |
| `src/app-actions.js` | Where the real app's router plugs in (the prototype only shows the action) |
| `src/view.js`, `src/recording-tests.js` | Talk tab and Test recordings tab |
| `sw.js` | Offline cache |

## Change it
| What | Where |
|---|---|
| Intents, phrases, reply text, buttons, gate, confirmation | `intents.json` (checked at start-up; mistakes are listed on screen) |
| Voices | `voices.json`: the list in the voice picker. Clips live in `audio/<voice id>/<reply id>.mp3` |
| Reply audio | `npm run audio:missing` lists missing or outdated clips; `tools/generate_voices.py` makes them (below) |
| Sound effects | `"sound"` on an intent (`sparkle`, `tada`, `pop`, `chime`, `bounce`), defined in `src/sounds.js` |
| Live data | `data/child.json` is sample data; point `liveDataUrl` at your API |
| What actions do | `src/app-actions.js` |
| Speech detection settings | `src/speech-worker.js` |

Phrases: `phrases` score by word count, and words of 5+ letters may be one letter off. `weakPhrases`
(e.g. "help") lose to any real phrase. `ignoreIfNegated` skips "I do not want to ...".
Write reply text without contractions ("did not", not "didn't"): Kokoro skips them.

## Live data from the backend
Replies like "You have 42 stars" use data fetched when the child asks (`liveDataUrl` in `intents.json`;
`data/child.json` is the sample). The backend returns one JSON object with the fields the templates use:
```json
{ "stars": 42, "streak": 5, "level": 3, "unit": "Animals", "nextLesson": "Animal sounds", "lessonsThisWeek": 9, "minutesToday": 18 }
```
The reply is spoken in the buddy's voice by stitching saved clips: the fixed words of each template in
`liveReplies`, the numbers 0–100, and the names listed in `spokenValues` (unit and lesson names). A value with
no clip (a number over 100, a new lesson name) makes that one sentence use the device voice. Add new content
names to `spokenValues` and run the generator. If the request fails or takes over 4 s, the saved reply is used.

## Voices
Pick a voice under **Buddy** in the app (it plays a sample); the choice is remembered on that device. **Fun sounds**
turns the effects on or off. Live replies (stars, progress) still use the device voice, because their numbers change.

Clips are generated once on a computer and shipped as MP3s, so the phone never runs these models:
```
uv venv --python 3.11 .voices/kokoro     && uv pip install --python .voices/kokoro/bin/python "kokoro>=0.9.4" soundfile
uv venv --python 3.11 .voices/chatterbox && uv pip install --python .voices/chatterbox/bin/python chatterbox-tts soundfile
.voices/kokoro/bin/python tools/generate_voices.py kokoro
.voices/chatterbox/bin/python tools/generate_voices.py chatterbox
```
Only clips whose text changed are regenerated (`--force` redoes all, `--voice` / `--reply` pick some).
To give the buddy its own voice, add `"reference": "path/to/sample.wav"` (10+ s of a consenting speaker) to a
Chatterbox voice. Chatterbox output carries Resemble AI's inaudible watermark.

| Voice | Licence |
|---|---|
| Chatterbox (Resemble AI) | MIT |
| Kokoro-82M | Apache-2.0 |

## Tests
- `npm test` runs the engine, helper and offline-cache checks (Node 20+).
- In the app, **Test recordings** runs audio files through the real model. Name them `<intent id>__<anything>.wav`,
  e.g. `play_game__aarav1.wav`, to get a score. Use `none__` for speech that should not match.

## Licences
Third-party components and their licences: see `licenses/`.
`lib/sherpa-onnx-wasm-web.js` is the npm 2.0.4 loader with three small changes, noted at the top of the file.
The engine (`lib/sherpa-onnx-wasm-nodejs.wasm`) starts with 64 MB instead of the npm build's 512 MB and grows as needed;
after replacing it with a new sherpa-onnx version, run `node tools/wasm-memory.js 64`.
