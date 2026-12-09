# Publishing and the scheduler

The user queues an image, a reel or a carousel for @-account publication now or at a set time; the app publishes it once,
survives a crash halfway, and shows what happened on the Расписание page. The Trial Reels queue builds on this and has its own spec to come.

## Data

- `PublishRequest` (`src/domain/types.ts`): `image` (an `imageUrl`), `reel` (a `videoFile` in `data/uploads`, `shareToFeed`, `trial`, optional `coverMs` and co-authors) or `carousel` (child URLs).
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
- **PUB-03** Instagram takes a reel the app uploads from the Mac's disk. [verify: contract]
  - contract: PUB-C1
  - test: graph.test.ts › GraphSource writing › uploads a reel from a local file with the resumable protocol
  - test: graph.test.ts › GraphSource edges › builds the upload address itself when Instagram does not return one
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

## External contracts

| ID | Call | Assumption | Status |
| --- | --- | --- | --- |
| PUB-C1 | POST graph.instagram.com/{v}/me/media (media_type=REELS, upload_type=resumable), then POST rupload.facebook.com/ig-api-upload/{v}/{container} | Instagram returns a container id and an upload address, and takes the file's bytes there | broken 2026-11-11 |
| PUB-C2 | POST me/media with image_url | Instagram fetches the image from a public URL into a container | docs-only |
| PUB-C3 | POST me/media with video_url and is_carousel_item, then media_type=CAROUSEL with children | Child containers, then one carousel container | docs-only |
| PUB-C4 | GET {container}?fields=status_code,status | IN_PROGRESS until FINISHED; ERROR carries a message | docs-only |
| PUB-C5 | POST me/media_publish with creation_id | Publishes a finished container and returns the media id | docs-only |
| PUB-C6 | trial_params {graduation_strategy} on a REELS container | Instagram makes it a trial reel | docs-only |

PUB-C1 was refused live on 2026-11-11 (the Rhodes reel, post 3): "The parameter video_url is required" (code 100), on API versions v23.0, v24.0 and v25.0,
with the parameters in the body or the query, and on `me/` or the account id. The unit tests mock this call, so every gate was green while the feature never worked.
Only PUB-C1 has a criterion resting on it, because it is the one the app relies on. The other rows become criteria the first time the app uses them live.

## Design

`/api/publish` checks the request at the boundary (zod) and resolves a reel's file inside `data/uploads`; a post due now is published in the same request.
The scheduler claims due posts in the store, so a post is claimed once; the container id is saved before waiting on it, so a restart continues instead of uploading twice.
`GraphSource.publish` creates the container (or takes the saved one), polls its status every 5 s up to 60 times, then publishes it.

Instagram with Instagram Login needs a public `video_url` for reels (PUB-C1). The fix is to serve the upload at a public address
(the `publicBaseUrl` setting and `/media/` exist for images already) and send `video_url`; how to expose the Mac to the internet is the user's decision.

## Out of scope

- The Trial Reels queue (slots, batches, moving and repacking): its own spec.
- Checks before queueing (`/api/checks`), covers (`/api/covers`) and the co-author list (`/api/collabs`): their own specs.
