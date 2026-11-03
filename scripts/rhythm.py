# A track's rhythm for IG Studio, measured by librosa: the tempo, where the beats fall and how loud it is
# every tenth of a second. Prints one JSON line; what to make of it is decided in src/domain/rhythm.ts.
# Run isolated (python -I): the working directory may hold folders named like Python modules.
import json
import sys

import librosa
import numpy as np

SAMPLE_RATE = 22050
STEP = 0.1


def rhythm(path):
    y, sr = librosa.load(path, sr=SAMPLE_RATE, mono=True)
    onsets = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beats = librosa.beat.beat_track(onset_envelope=onsets, sr=sr, units="time")
    hop = int(sr * STEP)
    rms = librosa.feature.rms(y=y, frame_length=2 * hop, hop_length=hop)[0]
    peak = float(rms.max()) or 1.0
    return {
        "duration": round(len(y) / sr, 3),
        "tempo": round(float(np.atleast_1d(tempo)[0]), 1),
        "beats": [round(float(b), 3) for b in beats],
        "energy": [round(float(v) / peak, 3) for v in rms],
        "step": STEP,
    }


if __name__ == "__main__":
    print(json.dumps(rhythm(sys.argv[1])))
