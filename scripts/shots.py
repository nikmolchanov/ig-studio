"""How steady a clip is, every half second: rotation, movement and hard cuts, measured with OpenCV.

Usage: python -I shots.py <small video>    (IG Studio makes the small copy with ffmpeg first)
Prints one JSON line: [{"t": seconds, "rotation": degrees per second, "motion": px per frame, "cut": bool}, ...]

Rotation comes from the similarity transform between frames (corners tracked with Lucas-Kanade), so it sees
a drone orbiting or yawing, which brightness and scene-change filters do not.
"""
import json
import math
import sys

import cv2
import numpy as np

WIDTH = 320
STEP = 0.5
CUT = 25.0  # mean grey difference of a hard cut; a moving drone shot stays under 10


def turn(prev, gray):
    corners = cv2.goodFeaturesToTrack(prev, 300, 0.01, 6)
    if corners is None:
        return 0.0, 0.0
    moved, ok, _ = cv2.calcOpticalFlowPyrLK(prev, gray, corners, None)
    if ok is None or ok.sum() < 10:
        return 0.0, 0.0
    m, _ = cv2.estimateAffinePartial2D(corners[ok == 1], moved[ok == 1])
    if m is None:
        return 0.0, 0.0
    return abs(math.degrees(math.atan2(m[1, 0], m[0, 0]))), float(np.hypot(m[0, 2], m[1, 2]))


def main(path):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    per = max(1, round(fps * STEP))
    prev, rows = None, []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        gray = cv2.cvtColor(cv2.resize(frame, (WIDTH, round(WIDTH * frame.shape[0] / frame.shape[1]))), cv2.COLOR_BGR2GRAY)
        if prev is not None:
            rotation, motion = turn(prev, gray)
            rows.append((rotation * fps, motion, float(np.abs(gray.astype(int) - prev.astype(int)).mean())))
        prev = gray
    out = []
    for i in range(0, len(rows), per):
        part = rows[i:i + per]
        out.append({
            "t": round(i / fps, 2),
            "rotation": round(sum(r[0] for r in part) / len(part), 2),
            "motion": round(sum(r[1] for r in part) / len(part), 2),
            "cut": any(r[2] > CUT for r in part),
        })
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1])
