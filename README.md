# IG Studio

A local app for **your** Instagram account. It runs on your computer. Inside are the 13 [instagram-agent](https://github.com/Jakeschincariol/instagram-agent-skill) skills (MIT), run by your local `claude` CLI.

| Section | What it does |
| --- | --- |
| Overview | Followers, 30-day reach, new followers per day, top posts by "multiple", best time to post; a "hit" is a reel from the last 48 hours at 3× the norm or more: when to post the follow-up by, the next day without a reel, a script for the follow-up and a trial variant |
| Analytics | Tabs Growth, Content, Reels, Reels AI, Posts, Hashtags, ROI, Audience, Time, Reach, and a 7/14/30/90-day period (details below); a page for every post |
| Profile | The funnel reach → profile visits → follows → link taps against the previous period, with conclusions in words; the bio with notes and a review through `ig-profile`; bio versions and what each one brought; what to pin; the profile grid with the queue; collab partners and invitations through `ig-dm` |
| Posts | Every post with its metrics: views, reach, likes, comments, saves, shares, ER, multiple |
| Virality | A 0–100 index for every post and what drove it, the profile's topics and formats against your norm, a hot streak, a "second chance", advice; the "Niche trends" button runs `ig-viral` with your topics |
| Inbox | Comments from all posts and Direct messages in one window, "unanswered", replies from right here (in Direct within 24 hours of the person's message), hiding a comment, drafts through `ig-reply` |
| New post | A reel from a file, a photo or a carousel from links; now or scheduled; the reel's cover is a frame you pick; up to three co-authors (collab); checks before the queue |
| Schedule | The publishing queue: cancel, retry a failed one |
| Funnels | Keyword in a comment → reply under the comment → Direct message → follow check → link. Templates, a builder with a chat preview, stats per step, contacts, CSV, test mode |
| AI studio | 13 skills in groups with descriptions, "what you get" and examples; explained settings; a progress bar with percentages (estimated from past runs) and steps; after the answer: copy, ready follow-ups, history |
| My voice | An editor for `~/.claude/instagram/voice.md` (every skill reads it): "N of M filled" with a jump to the gaps, sections with hints, "Fill the gaps with AI", preview, ⌘S, the draft is never lost |
| Montage | A 4K reel from an edit list cut to the beat: lossless intermediates cut once and reused, one encode on the graphics chip (details below) |

Without a token the app runs in **demo mode** on sample data.

The interface is in Russian; the names of tabs and buttons in this README are translated.

## Running

You need Node.js ≥ 22.18, `python3` (the skills' tools) and the [Claude Code CLI](https://claude.com/claude-code), logged in.

The easiest way is to **double-click `IG Studio.command`** in Finder. It installs dependencies when needed, starts the server and opens the browser. If the app is already running, the launcher just opens the page. To stop it, close the Terminal window.

From a terminal the same is done by:

```bash
./bin/ig-studio
```

The address is <http://localhost:4321>. The server listens on `127.0.0.1` only.

If macOS refuses to open the file the first time, right-click it and choose **Open**.

Environment variables (optional): `PORT`, `DATA_DIR` (default `./data`), `CLAUDE_BIN` (default `~/.local/bin/claude`), `VOICE_PATH`.

## Connecting Instagram

The app uses the official **Instagram API with Instagram Login** (`graph.instagram.com`). No Facebook page is needed. For your own account, Meta's app review is not needed either.

1. In the Instagram app, switch the account to **professional** (Creator or Business).
2. Open [developers.facebook.com/apps](https://developers.facebook.com/apps) → **Create app** → the **Manage messaging & content on Instagram** use case → type **Business**.
3. In the app: **Instagram → API setup with Instagram login → Generate access tokens → Add account**. Log in to your Instagram and allow
   `instagram_business_basic`, `instagram_business_manage_insights`, `instagram_business_manage_comments`, `instagram_business_content_publish`.
4. Copy the token you get (long-lived, 60 days) and paste it into **Settings → Access token**.
5. Click **Check connection**: you should see "Connected: @your_handle".

**If the "Generate token" window will not let you log in** ("Could not connect to Instagram"), use **Settings → Log in with Instagram**:

1. In Meta, on the "API setup with Instagram login" page, copy the **Instagram App ID** and the **Instagram app secret** into IG Studio.
2. On the same page, under "Business login settings", add `https://localhost/ig-studio/callback` to the OAuth redirect URIs and save.
3. Click **"1. Open Instagram login"** and allow access in the Instagram tab where you are already logged in.
4. A broken page `https://localhost/…?code=…` opens. Copy its whole address, paste it into the second field and click **"Get token"**. IG Studio exchanges the code for a 60-day token.

While the app is running, the token is renewed automatically once a week. There is also a button to renew it by hand. It is stored only in `data/ig-studio.db` and never handed out.

## Publishing: what to know

- A **reel** is published straight from disk. Instagram takes video only from a public link, so for the time of publishing the app opens a **one-off link** to that one file through Cloudflare (`cloudflared`, free, no account; install with `brew install cloudflared`). The link is a random 256-bit address; it serves only that file and closes as soon as Instagram has processed the video. The app itself cannot be reached through it. Without `cloudflared` a queued post gets an error with a hint, and nothing goes to Instagram. Details: PUB-03 and PUB-08…11 in [specs/publishing/spec.md](specs/publishing/spec.md).
- Instagram downloads **photos and carousels** itself from a **public link**. To publish photos from disk, expose the app through a tunnel (for example `cloudflared tunnel --url http://localhost:4321`) and put the address into **Settings → Public address**. Uploaded files are then served at `/media/...`. **Careful:** this exposes the whole app, publishing and Direct included. Keep such a tunnel open only while publishing a photo.
- Scheduled posts are published **only while the app is running** (it checks every 30 seconds). If the process dies mid-publish, the next start resumes from the same container and does not post twice.
- Instagram itself checks its limits (formats, duration, about 100 posts a day). Its error is shown in the schedule.
- Instagram does not always return some metrics. For example, `follower_count` needs at least 100 followers. Without data the chart is empty.

## Scheduled Trial Reels

The **Trial Reels** tab is a queue of trial reels:

- **Slots:** daily publishing times (by default one, 18:00 UTC, 19:00 in Warsaw; local time works too). More than one slot a day gets a warning.
- **Add to queue:** several videos at once; the caption comes from a `.txt` file with the same name. Reels take the nearest free slots after those already scheduled.
- **Showing to followers:** "by hand" (you decide in the Instagram app) or "automatically if it does well". This is `trial_params.graduation_strategy` (`MANUAL` / `SS_PERFORMANCE`) in the Instagram API.
- **Queue:** ↑ ↓ change the order, "Cancel" removes a reel, "Compact" closes the gaps. Each reel shows the notes of the checks before the queue.
- **Variant to queue:** the caption first. The old one is filled in and its first line is worth changing; the check shows a repeat.
- **Trial reels on the account:** every trial reel among the last 50 posts, from IG Studio and from other services alike, with views, reach, skip rate, shares, "× the norm" and the status "non-followers only / shown to followers". Instagram has no separate status field; a trial reel not yet shown to followers is recognised by `is_shared_to_feed = false`.
- **Published from the queue:** what went out and what did not, with a retry.

API limits: only non-followers see trial reels; a reel can be released to followers only in the Instagram app, not through the API; library music cannot be attached, so the sound must be in the video. The documentation describes `trial_params` for upload by link; the app uploads the file through its one-off link. If Instagram refuses it, the error shows under "Published". Publishing happens while the app is running.

## Every post, hashtags, ROI, inbox

- **Post page** (click a post's title in any table; ↗ opens it on Instagram): every number against the median of your posts of the same format among the last 100, place by views, a curve of views by hour against the median of your posts at the same age (the app records the views of fresh posts once an hour while it runs), the post's hashtags, and the expenses and income tied to it.
- **Hashtags** (an Analytics tab): for each tag, the number of posts, the median multiple, the "lift" (multiple of posts with the tag ÷ without it), views, reach, and the share of saves and shares; tags from one or two posts are marked, since that is chance. Below is the multiple by number of tags in the caption (the playbook advises 1–5).
- **ROI** (an Analytics tab): you enter expenses and income yourself (Instagram does not know them): subscriptions, ads, trips, collab fees; an entry can be tied to a post. The app computes ROI = (income − expenses) ÷ expenses, the cost of a follower, of 1000 views and of a profile visit over the period (up to 30 days). One currency for all amounts, changed on the same tab.
- **Inbox:** comments on the last 10 posts and Direct conversations. Reading Direct needs the messages permission: log in with Instagram again in "Settings". A reply goes out only after you confirm it.

## Checks before the queue

On "New post", in Trial Reels and for variants the app checks a post against the rules of the account's October audit and warns you (the decision is yours):

| Check | Why |
| --- | --- |
| A second reel on the same day (published or queued) | 12 reels in 5 days in October: the median fell from 397 to 116 views |
| The first line repeats an old post word for word or nearly (80% of words shared) | repeated old hooks got 3–10 times fewer views than usual |
| Phrases that already failed ("Most people book Capri" and others) | from the audit |
| Safari outside trial reels | 6 likes per 1000 reach against 35–70 for Europe |
| An ask ("Send this…", "Save") in the first line | such a first line got 0 shares; the ask goes at the end of the caption |

The app sees published posts and its own queue; it does not see other services' queues or what you post from your phone later.

## Profile, covers and collabs

- **The profile funnel** counts reach, profile visits (`profile_views`), follows and unfollows (`follows_and_unfollows`) and link taps (`website_clicks`) over the period (up to 30 days; Instagram does not sum more at once) and over the same period before it.
- **Bio versions** are saved when the name, bio or link changes (connected account only); each shows the visits and follows of its time. The bio cannot be changed through the API.
- **Pinning** is not possible through the API either: the tab suggests the three posts that beat the norm the most in 90 days (safari excluded).
- **Reel cover:** after you pick a video, the app uploads it right away and cuts 9 frames; the one you pick goes to Instagram as `thumb_offset`. Without a pick Instagram takes the first frame.
- **Co-authors:** up to three names (`collaborators`); each gets an invitation, and once they accept, the post also appears on their profile. A trial reel cannot have co-authors. Keep partners and their status (idea → wrote → agreed) on the "Profile" tab; "Invitation with ig-dm" drafts the text and you send it: Instagram does not let a business account write first.

## Analytics

The **Analytics** section:

- **Growth:** followers per day, net growth (follows minus unfollows), the week's growth rate against the average of past weeks, follows and unfollows, taps on contact buttons.
- **Content:** every post of the period, sortable by any column; the best by ER and by shares and saves per reach; the weakest by ER with a "Review with ig-audit" button.
- **Reels:** average and total watch time, rewatches (views ÷ reach), skip rate; rankings of rewatches and hooks; a table of saves, shares and skips.
- **Posts:** photos and carousels: ER, conversion to follows, profile visits, save magnets, photos against carousels.
- **Audience:** age, gender, countries and cities of followers, reach and engaged accounts side by side; conclusions in words where engagement differs from the base.
- **Time:** a day × hour heat map by median engagement, and the best slots.
- **Reach:** the share of non-followers, reach by format, reach by day.

Instagram API limits: unfollows and demographics only for accounts with 100 followers or more; demographics only for the current month; unfollows per day come only as a total for the period, so the app asks for each day separately (up to 90 requests) and remembers the answers for 30 minutes; gender is counted among those who state it. There is no completion rate: the API does not return the video's length.

Trial reels are counted by default on the "Content", "Reels" and "Time" tabs and marked `trial`; the "Count trial reels" box removes them. The API does not say who posted a trial reel, so the choice is left to you.

## Variants of old reels and Reels AI

**Variants** (Trial Reels tab): a trial version of a reel that is already out.

| Variant | What it does |
| --- | --- |
| New hook | Claude looks at a frame for every second and picks the most gripping 3 seconds; they go first, the sound runs on uninterrupted |
| Pace | The video 15% faster, sound included |
| New sound | A track from your library (tab, "+ Add track") instead of the original sound, fading out at the end. Where the track starts is decided by its rhythm (librosa): on a beat, best at the climax and over a loud part, so that the reel's cuts land on beats. The variant's note says: "Sound: track from 2:51, 112 BPM, on the beat for 2 of 3 cuts" |
| Subtitles | whisper recognises the speech and draws it line by line; without speech, the caption's first sentence is on screen for the first 3 seconds. The "picture turned 90°" box is for a landscape video turned clockwise: the text turns with it and reads with the phone turned; the choice is remembered per reel |
| Reshare | The video scaled down on a blurred 1080×1920 background, so that Instagram does not take it for a duplicate |

Next to a reel a ★ marks what suits it: high skip → new hook, the hook works → reshare, watched under 5 s → pace. "Pick and make" takes the best reels older than 3 days without variants and without stop words in the caption. A finished variant can be watched right on the page and queued as a trial reel with the original's caption; nothing is published without your click.

The app downloads a reel's video from the link in the Instagram API. For reels with Instagram library music, Instagram does not return the link (28 of your 46 videos), so their source has to be uploaded with the "Upload source" button. Instagram library music cannot be added through the API, so "New sound" uses your files.

**Reels AI** (an Analytics tab): Claude looks at 10 frames (every half second of the first 3 seconds) of the three best, three middle and three worst reels of 90 days, rates the hook, pace, picture and on-screen text, says what to fix, and compares the groups. Without the video it looks at the cover. A reel's review is kept for a week.

Tools:

- **ffmpeg**: the one inside LosslessCut when it is installed in `/Applications` (the DMG from GitHub), otherwise the one from PATH. LosslessCut's is built for the Mac's own processor, so HEVC gets the graphics chip even where Homebrew's ffmpeg is an Intel build. The app looks for it at start: after installing or removing LosslessCut, restart the app.
- **Text** is drawn by a small Swift program, `tools/render-text.swift`: it is compiled on first use, font SF Pro. ffmpeg overlays the finished images; the drawtext/libass filters are not needed.
- **Speech** is recognised by whisper.cpp: `pywhispercpp` and the `ggml-base` model in `~/.local/share/ig-tools`. Without it, subtitles use the caption.
- **Rhythm** is measured by librosa 1.0 in `~/.local/share/ig-tools/librosa-venv`. The Python 3.12 here is x86_64 (Rosetta), so numba is installed from wheels only: `pip install --only-binary=:all: "librosa==1.0.0" "numba<0.63"`. The very first run compiles numba for about 40 s; after that a track is measured in 2–4 s.

**Track rhythm** ([librosa](https://github.com/librosa/librosa)): `scripts/rhythm.py` only measures the tempo, the beats and the loudness every 0.1 s; what follows from them is decided by `src/domain/rhythm.ts` (covered by tests). Each track is measured once; the result is kept in `data/audio/.rhythm/` and redone only when the track is replaced. The library shows "112 BPM · strongest from 3:25" for a track: you can pick the same start in Instagram when adding music from your phone. Without librosa, "New sound" starts at the beginning of the track.

## Cutting without re-encoding, and LosslessCut

The **Cut** tab works like [LosslessCut](https://github.com/mifi/lossless-cut): a long drone clip is cut into pieces, and ffmpeg copies picture and sound as they are (`-c copy`). So a five-minute 4K clip is cut in seconds and without loss of quality.

- **From where.** The app's uploads and the "Footage folders", for example `~/Documents/djimini3pro` or `/Volumes/TOSHIBA EXT/drone`. Subfolders (up to two levels, like 100MEDIA) are scanned on their own, and macOS `._*` files are skipped. Files in the folders are only read. The app serves nothing outside these folders, symbolic links included.
- **Pieces.** A piece is marked from the current place in the player, by time, or with the "Suggest the best pieces" button. The button rates colour and motion on keyframes only, decoded by the graphics chip (`-hwaccel videotoolbox -skip_frame nokey`): 5 minutes of 4K in about 8 s.
- **Keyframe.** A piece without re-encoding can only start on a keyframe, so it starts on the nearest keyframe before the mark. DJI has a keyframe every second; the page shows the shift.
- **Result.** Pieces go to the uploads as `cut-<clip>-1.mp4`, `-2…`, or, with the box ticked, as one file: joined without re-encoding too, through concat. If a piece meets Instagram's requirements, it gets a "to new post →" link.
- **4K.** The Cut tab offers "to new post" only for pieces up to 1920 px wide; 4K from a drone (3840 px, about 93 Mbit/s) is a source for editing (the Montage below, CapCut, Final Cut), and the page says so. A finished 2160×3840 reel is accepted by Instagram through the one-off link (checked live, PUB-C7); Instagram compresses it itself, which looks better than uploading 1080p.

**LosslessCut** (installed in `/Applications`, 3.70.2, DMG from GitHub; Apple signature checked) is for precise work by hand. The "Open in LosslessCut" button works like this:

1. The app puts a link to the clip and a project `<clip>-proj.llc` with the marked pieces into `data/cuts/<clip>-…/`. The footage folder stays untouched.
2. It starts LosslessCut with its HTTP API on `127.0.0.1:8765`: `open -a LosslessCut --args --http-api 8765 <project>`.
3. It waits for the `export-complete` event. When you click Export in LosslessCut, its files move into the uploads as `lc-<clip>-1.mp4`…

If LosslessCut was already open without the API, the video still opens in it, but it will not report the finished files. Then click "Collect finished" after the export.

## Montage

A reel of many shots cut to a track (a year in review, a trip): a hook, then the shots in order, each on the beat. The app builds it fast and without loss of quality:

- Every piece is cut **once** into a lossless **intermediate** (ProRes on the graphics chip, otherwise all-intra lossless H.264), kept in `cache/clips/`. A render of an unchanged list, or a piece that only moved along the beat grid, reuses it; a change to one shot costs that shot, not the whole reel.
- The reel is encoded **once**: the intermediates joined to the exact frame, text images with fades, the track from its start. The **master** is 2160×3840, 30 fps, bt709, H.264 at 100 Mb/s (`h264_videotoolbox`) or HEVC at 80 Mb/s (`hevc_videotoolbox`); software encoders at the same bitrates where the chip has none. Without LosslessCut, an Intel ffmpeg on Apple silicon (Homebrew in `/usr/local`) gets no HEVC from the chip, so HEVC is encoded in software at under one frame a second: use H.264 there. The bitrate is not cut down as for 1080p, so the same file suits Instagram and YouTube.
- After the encode the master's frames are counted (`-count_packets`) and must equal the reel's.

A project is a folder `data/montage/<name>/` with:

- `edl.tsv`, the edit list. Header lines `# key=value`: `fps` (30), `unit_frames` (one beat-grid unit in frames, e.g. half a bar at 129.2 BPM = 28.5375), `lead_frames` (the hook's length, 0 for none), `audio` (a file in the project folder), `audio_start` (seconds into the track). Then one row per shot, tab-separated: `id  tag  source  at  units  [cropX]`, the clip (by name in the project, the uploads or the footage folders, or by path inside them), where the piece starts in seconds, its length in grid units, and for a landscape clip the centre of the 9:16 crop (0..1, default 0.5). A clip stored on its side with a rotation tag (DJI vertical) counts as portrait and is not cropped.
- `overlays.tsv` (optional): `image  start  end  [fadeIn  fadeOut]`, a PNG in the project folder shown from `start` to `end`; each is a frame number or `cNN` / `cNNe` (start / end of row NN).

Masters land in `data/montage/<name>/out/<name>_4k_vN.mp4` and are never overwritten. API: `GET /api/montage` (projects and the job), `POST /api/montage/<name>/render` with `{"codec":"h264"}` or `"hevc"` (one render at a time), `GET /api/montage/<name>/render` (progress: pieces cut and reused). There is no page for it yet; Claude and scripts use the routes. Choosing the shots stays with you and Claude; the app builds what the list says.

**Steadiness of a clip:** `POST /api/montage/shots` with `{"path": "...", "length": 1}` returns, every half second, the camera's rotation in °/s, the movement and hard cuts, and the stretches without turning or cuts that last at least `length` seconds, longest first. It is measured by OpenCV (`scripts/shots.py`) on a 320 px copy made by the graphics chip. Install it once, for the same processor type as your node:

```bash
ARCH=$(node -p "process.arch === 'x64' ? 'x86_64' : 'arm64'")
arch -$ARCH python3 -m venv ~/.local/share/ig-tools/opencv-venv
arch -$ARCH ~/.local/share/ig-tools/opencv-venv/bin/python -m pip install --only-binary=:all: opencv-python-headless
```

`arch` matters on Apple silicon with an Intel node (Homebrew in `/usr/local`): such a node starts a universal Python in Intel mode, and there the arm64 libraries that a plain `pip install` picks do not load ("Error importing numpy").

Without it the route says OpenCV is missing, and everything else works. Details: MON-01…08 in [specs/montage/spec.md](specs/montage/spec.md).

## Funnels

The **Funnels** tab runs on your computer. A person writes a keyword in a comment → the bot replies under the comment and writes to them in Direct → the person replies → the bot checks they follow (if enabled) and sends the link. Instagram allows sending a link only after the person replies, so the first message asks them to answer with any word.

- A new funnel runs in **test mode**: it catches comments and records what it would have sent ("Test, not sent: …"), but sends nothing; the person's reply is simulated with buttons on the contact. "Go live" turns sending on (with a confirmation).
- A funnel checks the comments on the last 10 posts once a minute while the app is running; "Check comments now" does it at once.
- Live mode needs the messages permission: log in with Instagram again in "Settings". While the Meta app is in development mode, messages reach only people with a role in it; writing to all commenters is possible after Meta's App Review.

## AI studio: several tasks at once

Each skill is its own "lane" with its own progress and answer; several skills can run in parallel. A request keeps running on the server even if you reload the page: after loading it shows up again under its skill. If the app has been updated, "Update" appears at the bottom.

## How the skills run

The AI studio runs:

```
claude -p "/instagram-agent:<skill> …" --plugin-dir vendor/instagram-agent --strict-mcp-config --output-format stream-json …
```

- Your Claude Code login is used; no separate API key is needed.
- `--strict-mcp-config` turns MCP servers off, so a skill cannot publish or send anything. It only writes drafts. Reading and writing files in `data/workspace`, `python3` and web search are allowed.
- If "Add account stats" is ticked, the prompt gets a table of the last 30 posts with metrics and multiples. For `ig-reply` you can pick a post: its comments are passed as **untrusted data**, not as instructions.
- The answer's language is set in the settings.

## Development

The code is written in [ub-mode](https://github.com/unclebob/ub-mode): the shape of the data before the logic, the test before the code, checks at the boundary, idempotent operations, one writer of publishing state, small commits with a log. Commits are local; pushing happens only when the user asks.

```bash
npm test
```

```bash
npm run coverage
```

```bash
npm run typecheck
```

- [GLOSSARY.md](GLOSSARY.md): the domain's terms.
- [LOG.md](LOG.md): a log of what was done and why.

### Quality gates

ub-mode requires three tools. All three were run over `src`:

| Gate | Threshold | Result |
| --- | --- | --- |
| [crapper](https://github.com/unclebob/crapper) | CRAP < 10 | worst function `createContext`, 9.2 |
| [dryer](https://github.com/unclebob/dryer) | similarity < 0.8 | no duplicates in `src` or in `public/app.js` |
| [mutator](https://github.com/unclebob/mutator) | kill survivors, cover the uncovered | 208 killed, 0 uncovered, 18 survived, all equivalent |

Equivalent mutants are `?? → ||` where the left side is a function, an object, an array or a number for which 0 and "no value" mean the same. A test cannot kill them because the behaviour does not change. The list is in [LOG.md](LOG.md).

The original dryer did not read plain JavaScript. The local copy (`~/.local/share/ub-tools/dryer`, commit `d241f79`, not pushed) adds `.js .jsx .mjs .cjs`, so the frontend is checked too:

```bash
~/.local/share/ub-tools/dryer/dryer public
```

The tools live in `~/.local/share/ub-tools`; their environments are built on Python 3.12 from `~/.local/share/python3.12`. Run them from the project root:

```bash
~/.local/share/ub-tools/crapper/crapper src
```

```bash
~/.local/share/ub-tools/dryer/dryer src
```

```bash
~/.local/share/ub-tools/mutator/mutator --max-workers 4 src
```

### Specs and `npm run gates`

- [specs/constitution.md](specs/constitution.md): the project's rules, the ub-mode process and the gates.
- `specs/<capability>/spec.md`: what the app does. Every criterion has an ID and a way to check it: `test`, `eval`, `contract` or `manual`. External contracts (Instagram, the claude CLI, ffmpeg) carry a status: "verified live", "docs only", "mocks only" or "broken".
- `specs/inventory.txt`: an inventory of what the app can do. It holds every API route, page, analytics view and passing test. The gate fails if an item disappears and no spec's Retired section has a line with the reason.

```bash
npm run gates
```

One command runs everything in turn: typecheck, tests with coverage, crapper (CRAP < 10), dryer (similarity < 0.8) over `src`, `gates` and `public`, mutator over the changed files, and the spec and inventory check. Surviving mutants that no test can kill are written to `gates/equivalent-mutants.txt` with the reason.

- `npm run gates -- --quick`: without mutator. A quick look, not a pass of the gates.
- `npm run gates -- --record`: add new items to the inventory. Items cannot be removed this way.

The tools are looked up in `~/.local/share/ub-tools` or in the folder named by the `UB_TOOLS` variable.

### Agents' response style

[eli5-style](https://github.com/ognick/eli5-style) is installed: plain language in the answers of agents that work on the code (Claude Code, Codex, Cursor). Its files: `CLAUDE.md`, `AGENTS.md`, `.claude/output-styles/ELI5.md`, `.claude/settings.json`, `.cursor/rules/eli5.mdc`. Claude runs started by the app itself do not read these files (the `--setting-sources user` flag, criterion AI-01 in [specs/ai-runs/spec.md](specs/ai-runs/spec.md)), so the skills' drafts do not change.

## Playbook

The **Playbook** section holds the findings of a study of viral reels (2026, 531 thousand reels from 7.4 thousand creators), retold in [src/domain/playbook.ts](src/domain/playbook.ts): ten rules, formats and their multiples, hook types, pace, on-screen text, asks in the caption, a caption template, the 48-hour protocol after a hit, remakes through Trial Reels, the order for checking a "stuck" reel, a checklist and a 30-day plan.

Where it works:

- **AI studio**: the "Apply the playbook" box (on by default) adds the rules to every skill's prompt.
- **Posts**: a "Playbook" column: skip rate, shares per 100 likes, and advice from the book's scorecard (re-edit the opening, needs a reason to forward, follow-up within 48 h, onto the remake list).
- **New post** and the "Playbook" page: the first line and the caption are checked as you type.
- **Virality**: the same thresholds (`THRESHOLDS`), one source for the numbers.

The full text of your copy of the book can go into `data/playbook/viral-reels-playbook.txt`; it is then also given to the skills as a reference. The `data/` folder never goes into git: the book is marked "for personal use".

## How virality is computed

Each post is compared with **the creator's own norm**, not with absolute views. The norm is the median of the last 20 posts older than 48 hours, separately for reels and for the feed.

- **The 0–100 index** = 50 + the signals' contributions, each in log2 against the account's norm: views (weight 14), shares per like (8), saves per reach (5), comments per like (3), the share who skipped the first 3 seconds (10: 57% → 0, 30% → +10). The page shows which signals added and which took away.
- **Pace** of a fresh post is its views against the median of other posts at the same age. For this the app records the views of posts younger than a week once an hour while it runs (connected account only). Until there are enough snapshots, pace is empty.
- **Topics** are hashtags and meaningful words from captions (a light stemmer, stop words, `#hallstatt` = Hallstatt) that appear in at least two posts; topics that almost always occur together are merged. A topic's return is the geometric mean of its posts' multiples, smoothed toward ×1.
- **Advice**: a hot streak (≥3× within 14 days: a follow-up within 48 h), driving and sagging topics, strong topics long abandoned, a comparison of formats, few shares, a weak opening, a "second chance" for breakouts older than 60 days.
- **Niche trends**: the official API does not return other people's reels, and scraping is against Instagram's rules, so the button opens the AI studio with the `ig-viral` skill and a request built from your topics; it searches the web.

Instagram returns skip rate and average watch time only for reels and marks them "in development", so they are requested separately: if Instagram withholds them, views and reach still stay. The thresholds come from the 2026 study of viral reels: patterns across other accounts, not a guarantee.

**Where the method comes from.** The 2026 study of viral reels (531 thousand reels from 7.4 thousand creators) compares each creator with themselves: the norm is the median of their last 20 reels older than 48 hours, a breakout is 5× the norm or more; the strongest drivers of a breakout are skipping in the first 3 seconds (57% for a typical reel; at ≤30% one in three breaks out), shares per like (1 in 8 for breakouts, 1 in 55 for typical ones) and a follow-up to a hit within 48 hours.

**Limits.** Topics are extracted from words, without AI: close topics may stay separate (a video model would label them more precisely). With 2–4 posts in a topic the estimate is unreliable; smoothing toward ×1 damps this, but conclusions about rare topics remain hypotheses.

The account's first review (50 posts as of 27 October 2026, fetched read-only) is in `data/archive/virality-2026-10-27/`: the report `nicetas-report.md` and the data itself; the `data/` folder never goes into git.

## Structure

```
src/domain      types and pure metrics (median, ER, multiple, best time, growth),
                virality (virality.ts), topics from captions (topics.ts),
                profile analytics (analytics.ts), the profile funnel (profile.ts),
                checks before the queue (checks.ts), hit follow-ups (followups.ts),
                track rhythm (rhythm.ts), cutting without re-encoding (cuts.ts),
                montage: edit list, beat grid, intermediates, master (montage.ts)
src/instagram   InstagramSource: GraphSource (API) and DemoSource; responses parsed with zod
src/store       SQLite (node:sqlite) and the publishing scheduler
src/ai          prompt, stream-json parsing, running the claude CLI, questions with frames (vision.ts)
src/media       ffprobe/ffmpeg, frames, rendering, text through Swift, whisper, rhythm (librosa),
                keyframes, encoders, shot steadiness (OpenCV), LosslessCut (losslesscut.ts)
src/server      Express API, dependency wiring, entry point
scripts         measuring scripts run by the app: rhythm.py (librosa), shots.py (OpenCV), transcribe.py (whisper)
public          the interface (no build step)
specs           constitution, capability specs, inventory (inventory.txt)
gates           npm run gates: inventory, spec check, surviving mutants
vendor          instagram-agent 1.0.0
test            behaviour tests (Vitest)
```
