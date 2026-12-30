# Montage

The user makes a reel from many clips cut to a music track: a hook, then the shots in order, each on the beat.
The app builds it fast and without losing quality: every piece is cut once into a lossless **intermediate**, the reel is encoded once
on the Mac's graphics chip, and a change to one piece costs that piece, not a re-render of the whole reel.
The result is a 4K **master** for Instagram and YouTube alike: uploading 4K and letting Instagram compress it looks better than uploading 1080p.

## Data

- `Edl` (`src/domain/montage.ts`), the **edit list**, saved as `data/montage/<name>/edl.tsv`:
  - header lines `# key=value`: `fps` (30), `unit_frames` (one beat-grid unit in frames, e.g. half a bar at 129.2 BPM = 28.5375), `lead_frames` (the hook, 0 for none), `audio` (a file in the project folder) and `audio_start` (seconds into the track);
  - rows `id  tag  source  at  units  [cropX]`: a clip by name or path, where the piece starts, its length in grid units, the centre of the 9:16 crop of a landscape clip (0..1, default 0.5).
- `Overlay`: `overlays.tsv` rows `image  start  end  fadeIn  fadeOut`; start and end are a frame or `cNN` / `cNNe` (start / end of row NN). Images live in the project folder.
- `Shot`: where a row sits on the grid (start and length in frames).
- Intermediates in `data/montage/<name>/cache/clips/<key>.mov`; masters in `data/montage/<name>/out/<name>_4k_vN.mp4`, never overwritten.
- `ShotStats`: a clip's steadiness every half second (rotation °/s, movement, hard cut).

Clips are taken only from the project folder, the uploads and the footage folders set on the Cut tab; text images and the track only from the project folder.

## Criteria

- **MON-01** Every row's frames come from the beat grid: the first row lasts `lead_frames` (when set), each other row its `units`, and every boundary is rounded on its own, so the rows never drift off the beat and add up to the reel to the frame. [verify: test]
  - test: montage.test.ts › layout › MON-01 puts every row on the beat grid, rounding each boundary, so the rows add up to the reel
  - test: montage.test.ts › layout › MON-01 keeps the first row on the grid too when there is no hook
- **MON-02** Each piece is cut once into an intermediate keyed by its clip (path and size), start, crop and covered length (rounded up to 0.1 s plus 0.2 s); a piece that only moves along the grid (28 ↔ 29 frames) or a render of an unchanged list reuses it. [verify: test]
  - test: montage.test.ts › intermediates › MON-02 covers 28 and 29 frames alike, so a row moved on the grid keeps its intermediate
  - test: montage.test.ts › intermediates › MON-02 keys an intermediate by source, size, start, crop and length
  - test: montage-routes.test.ts › montage routes › MON-02 reuses every piece on the next render and after a row moves along the grid
- **MON-03** Intermediates are lossless and cut at any frame: ProRes on the graphics chip when ffmpeg has `prores_videotoolbox`, otherwise all-intra lossless H.264 (`-qp 0 -g 1`). [verify: test]
  - test: montage.test.ts › intermediates › MON-03 cuts lossless: ProRes on the graphics chip, else all-intra lossless H.264
  - test: montage-routes.test.ts › montage routes › MON-03 MON-04 cuts lossless ProRes, a landscape clip cropped around its centre
- **MON-04** A landscape clip (as players show it, after its rotation) is cropped to 9:16 around `cropX`, kept inside the frame; a portrait one is only scaled. The reel is encoded once: the intermediates joined to the exact frame, the text images with their fades, the track from `audio_start` with a short fade in and out, `-frames:v` equal to the reel. [verify: test]
  - test: montage.test.ts › intermediates › MON-04 crops a landscape frame to 9:16 around the centre asked, inside the frame; a portrait one is not cropped
  - test: media-montage.test.ts › parseDisplaySize › MON-04 turns a clip stored on its side, by its rotation side data or its rotate tag
  - test: montage.test.ts › the master › MON-04 encodes once: the joined pieces, the text with its fades, the track from its start, exactly the reel's frames
- **MON-05** The master is 2160×3840 at 30 fps, bt709: H.264 at 100 Mb/s (`h264_videotoolbox`) or, when asked, HEVC at 80 Mb/s (`hevc_videotoolbox`, tag hvc1); software encoders at the same bitrates when the chip has none. No 1080p deliverable. [verify: test]
  - contract: MON-C1
  - contract: MON-C3
  - test: montage.test.ts › encoders › MON-05 the 4K master is H.264 at 100 Mb/s or HEVC at 80 Mb/s on the graphics chip, software when the chip has no encoder
  - test: montage.test.ts › the master › MON-05 a reel without text or track maps the joined pieces only, as 2160x3840 bt709
  - test: media-montage.test.ts › Media for montage › MON-05 asks ffmpeg for its encoders once
  - test: montage-routes.test.ts › montage routes › MON-05 encodes HEVC when asked, and refuses another codec
- **MON-06** A footage clip's steadiness every half second (rotation, movement, hard cuts, measured by OpenCV on a small copy made on the graphics chip) and its steady stretches, longest first; without OpenCV the app says so and everything else works. [verify: test]
  - test: montage.test.ts › shot stats › MON-06 finds stretches without cuts or turning, longest first
  - test: media-montage.test.ts › Media for montage › MON-06 measures steadiness on a small copy made on the graphics chip, and reads the script's last line
  - test: media-montage.test.ts › Media for montage › MON-06 measures nothing when OpenCV is not installed
  - test: montage-routes.test.ts › montage routes › MON-06 reports how steady a footage clip is, and says when OpenCV is missing
  - test: montage-routes.test.ts › montage routes › MON-06 measures two clips at once without mixing them up, and leaves no copies behind
  - contract: MON-C4
  - route: POST /api/montage/shots
- **MON-07** A render runs as a background job, one at a time, with its progress (pieces cut and reused); after it the master's frame count is checked against the reel, and a mismatch fails the job with both numbers. [verify: test]
  - test: montage-routes.test.ts › montage routes › MON-07 renders in the background: cuts each piece, encodes the reel once and checks its frames
  - test: montage-routes.test.ts › montage routes › MON-07 fails a reel whose frames do not add up, and says so
  - test: montage-routes.test.ts › montage routes › MON-07 runs one montage at a time
  - route: GET /api/montage
  - route: POST /api/montage/:name/render
  - route: GET /api/montage/:name/render
- **MON-08** All of the app's video work runs on the ffmpeg and ffprobe inside LosslessCut when it is installed, so HEVC gets the graphics chip even where the ffmpeg from PATH is an Intel build; without LosslessCut, or when either of the two is missing in it, both come from PATH. [verify: test]
  - contract: MON-C5
  - test: tools.test.ts › mediaTools › MON-08 takes ffmpeg and ffprobe from LosslessCut when both are inside it
  - test: tools.test.ts › mediaTools › MON-08 takes both from PATH without LosslessCut, or when it lacks one of them
  - test: tools.test.ts › mediaTools › MON-08 looks for LosslessCut in /Applications by itself

## External contracts

| ID | Call | Assumption | Status |
| --- | --- | --- | --- |
| MON-C1 | `ffmpeg -c:v h264_videotoolbox -b:v 100M` and `prores_videotoolbox` at 2160×3840 | The Mac's ffmpeg has these encoders on the graphics chip, and H.264 holds the asked bitrate | verified 2026-12-30 |
| MON-C2 | concat demuxer with `outpoint` over all-intra intermediates | Each piece ends at the asked frame, since no frame of an all-intra file depends on another | verified 2026-12-30 |
| MON-C3 | `ffmpeg -c:v hevc_videotoolbox -allow_sw 1 -b:v 80M` at 2160×3840 | It opens and holds the asked bitrate; a native ffmpeg gets the graphics chip, an Intel one under Rosetta gets Apple's software encoder | verified 2026-12-30 |
| MON-C4 | `scripts/shots.py` with OpenCV 5.1, started by the app | It loads under the app's node, and its rotation is the camera's | verified 2026-12-30 |
| MON-C5 | `LosslessCut.app/Contents/Resources/ffmpeg` and `ffprobe` (LosslessCut 3.70.2, ffmpeg 8.1.3) | They run outside LosslessCut and have every encoder and filter the app uses | verified 2026-12-30 |

MON-C4 was seen on a still picture turned at 0, 1 and 3 °/s: measured 0, 1.1–1.2 and 3.0–3.4 °/s; drone clips gave 0–5 °/s, and hard cuts were found where the picture changes.
MON-C1 and MON-C3 were seen on this Mac (M4, macOS 15.6, Homebrew's Intel ffmpeg 9.1) with a noisy 4K test picture: H.264 106 Mb/s, HEVC 81 Mb/s.
Without `-allow_sw 1` HEVC failed there with -12908 ("Cannot create compression session"): a hardware HEVC session opens for an arm64 program and is refused to an Intel one.
Apple's software HEVC is slow at 4K (under one frame a second), so with an Intel ffmpeg H.264 is the practical choice.
MON-C5 was seen by running all of the app's video work on real clips with nothing but LosslessCut's programs: covers, pieces cut and joined, frame signals, steadiness, rhythm, speech, the five variants, and a 203-frame 4K montage, in H.264 (102 Mb/s) and in HEVC (82 Mb/s, 4 s from ready intermediates).
They have no `libx265`, which the app needs only where `hevc_videotoolbox` is missing.
MON-C2 was seen on ffmpeg 4.4 (Linux): six pieces of 132, 29, 28, 29, 57 and 28 frames joined into 303.

## Design

Pure parts in `src/domain/montage.ts`: parsing the edit list and the overlays, the grid, the intermediate key and covered length,
the crop, and the ffmpeg arguments of an intermediate, the concat list and the master. `Media` (`src/media/media.ts`) asks ffmpeg for its encoders
once, reads a clip's display size and a file's frame count from ffprobe, and runs `scripts/shots.py` (OpenCV, in `~/.local/share/ig-tools/opencv-venv`, run with `python -I`).
`mediaTools` (`src/media/tools.ts`) picks ffmpeg and ffprobe once, when the app starts, and always both from one place.
`src/server/montage.ts` checks every path before a job starts, then cuts the missing intermediates (to a `.part.mov` first, renamed when done) and encodes the master.
The beat grid's `unit_frames` comes from the track's tempo, measured by the existing rhythm step (`src/domain/rhythm.ts`).

## Out of scope

- Choosing the shots and their order: the user and Claude decide; the app builds what the edit list says. There is no page for it yet; the routes serve Claude and scripts.
- Publishing: a master is uploaded by hand.

## Retired
