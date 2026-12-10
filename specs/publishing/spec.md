# Publishing and the scheduler

The user queues an image, a reel or a carousel for @-account publication now or at a set time; the app publishes it once,
survives a crash halfway, and shows what happened on the Расписание page. The Trial Reels queue builds on this and has its own spec to come.

## Data

- `PublishRequest` (`src/domain/types.ts`): `image` (an `imageUrl`), `reel` (a `videoFile` in `data/uploads`, `shareToFeed`, `trial`, optional `coverMs` and co-authors) or `carousel` (child URLs).
- A **link** (`src/media/publiclink.ts`): a one-time public address of one file on the Mac, open while Instagram downloads and processes the reel.
- `ScheduledPost` state: `scheduled` → `publishing` (with the **container** id once it exists) → `published` (media id, time) or `failed` (Instagram's message, container id).
- `Scheduler` (`src/store/scheduler.ts`) is the only writer of that state. Ticks run one after another.

## Criteria

- **SCH-01** When a post's due time comes, the scheduler publishes it once, and not before. [verify: test]
  - test: scheduler.test.ts › Scheduler › publishes a post once it is due, and not before
  - route: POST /api/publish
- **SCH-02** When publishing fails, the post is marked failed with Instagram's message, which the queue shows. [verify: test]
  - test: scheduler.test.ts › Scheduler › records the error when publishing fails
  - route: GET /api/schedule
- **SCH-03** Two ticks that overlap never publish the same post twice. [verify: test]
  - test: scheduler.test.ts › Scheduler › does not publish twice when two ticks overlap
- **SCH-04** After a crash mid-publish, the next start goes on with the saved container instead of creating a second one, and never publishes an already published container again. [verify: test]
  - test: scheduler.test.ts › Scheduler › after a crash mid-publish, resumes with the saved container instead of creating a new one
  - test: graph.test.ts › GraphSource writing › resumes from an existing container instead of creating a second one
  - test: graph.test.ts › GraphSource writing › does not publish twice when the container is already published
- **SCH-05** A scheduled post can be cancelled and a failed one retried; only a post still scheduled can be moved, cancelled, and only a failed one retried. [verify: test]
  - test: scheduler.test.ts › Scheduler › cancels a scheduled post and retries a failed one
  - test: scheduler.test.ts › Scheduler › moves only a post that is still scheduled
  - test: app.test.ts › publishing › schedules a post for later and lets it be cancelled
  - test: app.test.ts › skills, AI and voice › rejects an empty follow-up and a follow-up to an unknown run, and retrying a post that did not fail
  - route: DELETE /api/schedule/:id
  - route: POST /api/schedule/:id/retry
- **SCH-06** The queue lists posts by due time. [verify: test]
  - test: scheduler.test.ts › Scheduler › lists posts by due time
  - route: GET /api/schedule
- **PUB-01** An image is published from its URL: container, wait until it is finished, publish. [verify: test]
  - test: app.test.ts › publishing › publishes an image now
  - test: graph.test.ts › GraphSource writing › publishes an image: container, wait until finished, publish
- **PUB-02** A reel is published from a file in the uploads folder; a path outside it, a missing upload or a malformed request is refused before anything is queued. [verify: test]
  - test: app.test.ts › publishing › uploads a video and publishes it as a reel from the uploads folder
  - test: app.test.ts › publishing › rejects a reel file outside the uploads folder, a missing upload, and a malformed request
  - route: POST /api/uploads
  - route: POST /api/publish
- **PUB-03** Instagram takes a reel from the Mac's disk: the app gives it a one-time public link to that file. [verify: contract]
  - contract: PUB-C7
  - test: graph.test.ts › GraphSource writing › PUB-03 sends a reel as a one-time public link to its file and closes the link once Instagram has processed it
  - test: app.test.ts › publishing › PUB-03 gives Instagram a one-time public link to the uploaded reel on a live account
- **PUB-04** A reel keeps its cover frame and up to three co-authors through the queue; a trial reel takes no co-authors. [verify: test]
  - test: app.test.ts › cover and co-authors › keeps a reel's cover frame and co-authors in the queue
  - test: app.test.ts › cover and co-authors › refuses more than three co-authors, a name Instagram would not take, and co-authors on a trial reel
  - test: graph.test.ts › GraphSource writing › sends the cover frame and the co-authors of a reel, and nothing of them when not given
  - test: graph.test.ts › GraphSource writing › sends the co-authors of a photo and of a carousel, not of its items
- **PUB-05** A trial reel goes out with its graduation strategy and without feed sharing; an ordinary reel without a graduation strategy. [verify: test]
  - test: graph.test.ts › trial reels › sends trial_params instead of share_to_feed for a trial reel
  - test: graph.test.ts › trial reels › sends no trial_params for an ordinary reel
- **PUB-06** A carousel is published from its child containers. [verify: test]
  - test: graph.test.ts › GraphSource writing › publishes a carousel from child containers
- **PUB-07** A container that never finishes is given up after 60 polls, and a failed one is named with its status when Instagram gives no message. [verify: test]
  - test: graph.test.ts › GraphSource edges › gives up after 60 polls of a container that never finishes
  - test: graph.test.ts › GraphSource edges › names the container and status when a failed container has no message
  - test: graph.test.ts › names the container when Instagram sends an empty error status
- **PUB-08** The link serves only its one file, under a random 256-bit name. Any other address, another method, and the same address once closed get 404; the app itself is never reachable through it. [verify: test]
- **PUB-09** The link answers HEAD and byte ranges, so Instagram can download the video in parts. [verify: test]
- **PUB-10** The link and the tunnel close as soon as Instagram has finished or failed processing the reel, also on an error; an image, or a reel resumed with a saved container, opens no link. [verify: test]
- **PUB-11** When the tunnel does not start (no cloudflared, no address within 30 s, the address does not answer within two minutes), the post fails with a message that says what to do, and nothing goes to Instagram. [verify: test]

## External contracts

| ID | Call | Assumption | Status |
| --- | --- | --- | --- |
| PUB-C1 | POST graph.instagram.com/{v}/me/media (media_type=REELS, upload_type=resumable), then POST rupload.facebook.com/ig-api-upload/{v}/{container} | Instagram returns a container id and an upload address, and takes the file's bytes there | broken 2026-11-11 |
| PUB-C7 | POST me/media (media_type=REELS, video_url on a trycloudflare.com quick tunnel), then GET {container} | Instagram downloads the reel from the link and the container reaches FINISHED | verified 2026-12-10 |
| PUB-C2 | POST me/media with image_url | Instagram fetches the image from a public URL into a container | docs-only |
| PUB-C3 | POST me/media with video_url and is_carousel_item, then media_type=CAROUSEL with children | Child containers, then one carousel container | docs-only |
| PUB-C4 | GET {container}?fields=status_code,status | IN_PROGRESS until FINISHED; ERROR carries a message | docs-only |
| PUB-C5 | POST me/media_publish with creation_id | Publishes a finished container and returns the media id | docs-only |
| PUB-C6 | trial_params {graduation_strategy} on a REELS container | Instagram makes it a trial reel | docs-only |

PUB-C1 was refused live on 2026-11-11 (the Rhodes reel, post 3): "The parameter video_url is required" (code 100), on API versions v23.0, v24.0 and v25.0,
with the parameters in the body or the query, and on `me/` or the account id. The unit tests mock this call, so every gate was green while the feature never worked.
PUB-C7 was checked live on 2026-12-10 with the 4K Rhodes reel (142 MB, 2160×3840): the link answered from the internet after 9 s,
Instagram took the container and processed it to FINISHED. It was not published; an unpublished container expires in 24 hours.
Found on the way: a new quick-tunnel address may not be in DNS for some seconds, and resolvers then remember "no such name" for
60 s, so the link is checked for two minutes before it is given up (PUB-11). A sleeping Mac drops the tunnel, and Cloudflare deletes it.
No criterion rests on PUB-C1 since 2026-12-09: reels go by public link (PUB-C7). Its row stays as the record of why.
Only PUB-C7 has a criterion resting on it, because it is the one the app relies on. The other rows become criteria the first time the app uses them live.

## Design

`/api/publish` checks the request at the boundary (zod) and resolves a reel's file inside `data/uploads`; a post due now is published in the same request.
The scheduler claims due posts in the store, so a post is claimed once; the container id is saved before waiting on it, so a restart continues instead of uploading twice.
`GraphSource.publish` creates the container (or takes the saved one), polls its status every 5 s up to 60 times, then publishes it.

Instagram with Instagram Login takes a reel only from a public `video_url` (PUB-C1). For each reel `GraphSource` asks for a link (`share`),
creates the container with it, waits until the container is processed and then closes the link, before `media_publish`.
A link is a `FileRelay` (`src/media/relay.ts`) on 127.0.0.1 with one random path, behind a Cloudflare quick tunnel
(`cloudflared tunnel --url`, no account): the tunnel reaches the relay only, never the app with its token. The link is handed out
only once it answers a HEAD from the internet. A crash leaves no link behind: the relay dies with the app, and a tunnel left
running reaches nothing. On a restart with a saved container no link is opened; if Instagram had not finished downloading,
the container fails and the post can be retried.

## Retired

- `test: test/graph.test.ts › GraphSource writing › uploads a reel from a local file with the resumable protocol` — Instagram Login refuses resumable upload (PUB-C1); reels go by public link now (PUB-03, LOG 85).
- `test: test/graph.test.ts › GraphSource edges › builds the upload address itself when Instagram does not return one` — the upload address belonged to resumable upload, which is gone (PUB-C1, LOG 85).

## Out of scope

- The Trial Reels queue (slots, batches, moving and repacking): its own spec.
- Checks before queueing (`/api/checks`), covers (`/api/covers`) and the co-author list (`/api/collabs`): their own specs.
