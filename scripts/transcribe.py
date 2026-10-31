"""Speech in a 16 kHz mono WAV as JSON lines for subtitles: [{"start": s, "end": s, "text": "..."}].

Run with the whisper venv's Python: transcribe.py <ggml model> <audio.wav>. Logs go to stderr, JSON to stdout.
"""
import json
import logging
import sys

from pywhispercpp.model import Model


def main() -> None:
    logging.disable(logging.CRITICAL)
    model_path, wav = sys.argv[1], sys.argv[2]
    model = Model(model_path, print_realtime=False, print_progress=False)
    segments = model.transcribe(wav, language="auto")
    # whisper.cpp times are in hundredths of a second.
    print(json.dumps([{"start": s.t0 / 100, "end": s.t1 / 100, "text": s.text} for s in segments], ensure_ascii=False))


if __name__ == "__main__":
    main()
