"""Generates the saved clips, audio/<voice id>/<clip id>.mp3, for every voice in voices.json: each reply,
plus the pieces live replies are stitched from (see src/live-data.js; the list comes from tools/clip-list.js).

Each engine runs in its own environment (see README), so run the script once per engine:
    .voices/kokoro/bin/python tools/generate_voices.py kokoro
    .voices/chatterbox/bin/python tools/generate_voices.py chatterbox

A clip is only regenerated when its reply text changed (tracked in audio/<voice id>/manifest.json),
so editing one reply re-records one clip. Use --force to redo everything, --voice to pick one voice,
--reply to pick some replies.
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
PEAK = 0.89       # about -1 dBFS, so every voice plays at the same loudness
FADE_S = 0.02     # avoids clicks at the start and end
EDGE_SILENCE_S = 0.05


def clip_texts() -> dict:
    """{clip id: text}, from the same code the app uses."""
    out = subprocess.run(["node", str(ROOT / "tools" / "clip-list.js")], check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


def text_hash(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def tidy(audio: np.ndarray, rate: int) -> np.ndarray:
    """Trims leading/trailing silence, normalises the peak and fades the edges."""
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    loud = np.flatnonzero(np.abs(audio) > 0.01)
    if loud.size:
        pad = int(EDGE_SILENCE_S * rate)
        audio = audio[max(0, loud[0] - pad): loud[-1] + pad]
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 0:
        audio = audio * (PEAK / peak)
    fade = min(int(FADE_S * rate), audio.size // 2)
    if fade:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        audio[:fade] *= ramp
        audio[-fade:] *= ramp[::-1]
    return audio


class KokoroEngine:
    """Kokoro-82M (Apache-2.0). Voice ids: af_/am_ = American, bf_/bm_ = British."""

    rate = 24000

    def __init__(self):
        from kokoro import KPipeline
        self._make_pipeline = KPipeline
        self._pipelines = {}

    def speak(self, text: str, voice: dict) -> np.ndarray:
        lang = voice["voice"][0]  # "a" (American) or "b" (British)
        pipeline = self._pipelines.get(lang)
        if pipeline is None:
            pipeline = self._pipelines[lang] = self._make_pipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M")
        parts = [np.asarray(audio) for _, _, audio in pipeline(text, voice=voice["voice"], speed=voice.get("speed", 1.0))]
        return np.concatenate(parts)


class ChatterboxEngine:
    """Chatterbox (MIT). exaggeration raises expressiveness; a lower cfg_weight suits livelier speech.
    An optional "reference" (a WAV of a consenting speaker) clones that voice."""

    def __init__(self):
        import torch
        from chatterbox.tts import ChatterboxTTS

        device = "mps" if torch.backends.mps.is_available() else "cpu"
        # The checkpoints were saved on CUDA; map them to this machine's device.
        original_load = torch.load
        torch.load = lambda *args, **kwargs: original_load(*args, **{"map_location": torch.device(device), **kwargs})
        try:
            self._model = ChatterboxTTS.from_pretrained(device=device)
        finally:
            torch.load = original_load
        self.rate = self._model.sr
        self._torch = torch

    def speak(self, text: str, voice: dict) -> np.ndarray:
        reference = voice.get("reference")
        with self._torch.inference_mode():
            wav = self._model.generate(
                text,
                audio_prompt_path=str(ROOT / reference) if reference else None,
                exaggeration=voice.get("exaggeration", 0.5),
                cfg_weight=voice.get("cfg_weight", 0.5),
            )
        return wav.squeeze(0).cpu().numpy()


ENGINES = {"kokoro": KokoroEngine, "chatterbox": ChatterboxEngine}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("engine", choices=sorted(ENGINES))
    parser.add_argument("--voice", action="append", help="voice id from voices.json (repeatable)")
    parser.add_argument("--reply", action="append", help="clip id, e.g. a reply id from intents.json (repeatable)")
    parser.add_argument("--force", action="store_true", help="regenerate even if the text is unchanged")
    args = parser.parse_args()

    replies = clip_texts()
    voices = [v for v in json.loads((ROOT / "voices.json").read_text())["options"]
              if v["engine"] == args.engine and (not args.voice or v["id"] in args.voice)]
    if not voices:
        print(f"No {args.engine} voices selected in voices.json", file=sys.stderr)
        return 1
    unknown = set(args.reply or []) - replies.keys()
    if unknown:
        print(f"Unknown clip ids: {', '.join(sorted(unknown))}", file=sys.stderr)
        return 1
    wanted = {k: v for k, v in replies.items() if not args.reply or k in args.reply}

    engine = ENGINES[args.engine]()
    failures = 0
    for voice in voices:
        folder = ROOT / "audio" / voice["id"]
        folder.mkdir(parents=True, exist_ok=True)
        manifest_path = folder / "manifest.json"
        manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
        for reply_id, text in wanted.items():
            target = folder / f"{reply_id}.mp3"
            if not args.force and target.exists() and manifest.get(reply_id) == text_hash(text):
                continue
            print(f"{voice['id']}/{reply_id}: {text}", flush=True)
            try:
                audio = tidy(engine.speak(text, voice), engine.rate)
                sf.write(target, audio, engine.rate, format="MP3")
                manifest[reply_id] = text_hash(text)
                # Saved after every clip, so an interrupted run keeps its progress.
                manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
            except Exception as error:  # one bad reply must not stop the batch
                failures += 1
                print(f"  failed: {error}", file=sys.stderr, flush=True)
        for stale in set(manifest) - replies.keys():  # clips no longer needed
            (folder / f"{stale}.mp3").unlink(missing_ok=True)
            del manifest[stale]
        manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
