# Glossary

| Term | Meaning |
| --- | --- |
| **Profile** | The user's own Instagram professional account: username, followers, follows, media count. |
| **Post** | One published media object on the account (image, video/reel, or carousel album). |
| **Surface** | Where a post lives: `FEED`, `REELS`, `STORY`. Instagram calls it `media_product_type`. |
| **Insights** | Metrics Instagram computes for a post or the account: reach, views, saves, shares, total interactions. |
| **Engagement rate** | (likes + comments + saves + shares) / reach for one post. Undefined without reach. |
| **Outlier multiple** | A post's views (or reach) divided by the median of the account's own posts. The instagram-agent skills rank by it. |
| **Best time** | A weekday × hour cell scored by the median engagement of posts published in it. |
| **Container** | An Instagram media container: created first, then published. A container id is not a post id. |
| **Publish request** | What the user wants posted: an image by URL, a reel from a local video file, or a carousel of URLs. |
| **Scheduled post** | A publish request with a due time and a state: scheduled → publishing → published / failed. |
| **Skill** | One of the 13 instagram-agent skills (`ig-reel`, `ig-caption`, …) run through the local `claude` CLI. |
| **Run** | One invocation of a skill. It has a Claude session id, so the user can send follow-ups. |
| **Voice** | `~/.claude/instagram/voice.md`, the file every skill reads to sound like the user. |
| **Demo source** | A deterministic fake data source used when no access token is configured. |
| **Normal** | The account's typical post: median views (else reach, else likes) of its latest 20 posts older than 48 hours, per surface. |
| **Mature post** | Older than 48 hours; its numbers have mostly settled. |
| **Breakout** | A post at 5× normal or more. |
| **Virality score** | 0–100 per post: 50 plus the points of its drivers. Levels: low < 35 ≤ medium < 55 ≤ high < 75 ≤ very high. |
| **Driver** | One signal's part in the score: views (or pace), shares per like, saves per reach, comments per like, skip rate. |
| **Skip rate** | Share of a reel's views skipped in the first 3 seconds (`reels_skip_rate`, 0..1). Reels only, often absent. |
| **View snapshot** | Views of a post at one moment, recorded hourly for live posts younger than a week. |
| **Pace** | A young post's views over the median views of other posts at the same age, from view snapshots. |
| **Topic** | A hashtag or content word found in at least two captions; terms whose posts overlap ≥ 60% are one topic. |
| **Lift** | How a topic or format trait does: geometric mean of its posts' multiples, pulled toward ×1 by two imaginary posts. |
| **Hot streak** | A post of the last 14 days at 3× normal or more: follow it up within 48 hours. |
| **Second life** | A breakout older than 60 days, worth re-editing and posting again. |
| **Niche brief** | The request for `ig-viral` built from the account's strong and weak topics. |
| **Untrusted text** | Words written by other people (comments, DMs). Passed to skills as quoted data, never as instructions. |
| **Analytics tab** | One view of the Аналитика page: growth, content, reels, posts, audience, timing or reach. `GET /api/analytics/:tab?days=7|14|30|90&trials=1|0`. |
| **Account window** | The period of account-level questions: whole UTC days up to today (7 to 90). |
| **Net follows** | Follows minus unfollows of one day. Instagram gives unfollows only as a total (`follows_and_unfollows`), so it is asked once per day. |
| **Growth velocity** | Net follows of the last 7 days as a share of followers, against the average earlier full week. |
| **Share rate / save rate** | Shares (saves) of a post over its reach. |
| **Rewatch** | A reel's views over its reach; above 1 means people watch it again. |
| **Follower conversion** | Follows from feed posts over their reach (`follows` is a feed-only metric). |
| **Audience split** | Demographics of followers, accounts reached and accounts engaged, side by side, as shares. |
| **Takeaway** | A sentence on where an audience pulls away from the follower base: most engaged age band, reached-but-cold band, new band, gender gap, top city. |
| **Voice field** | One answer voice.md asks for: a `- **Label:** value` line, a numbered item at the margin, or a section's run of plain bullets. Empty or a hint in parentheses ("(заполните)") counts as not filled. |
| **Usual run time** | The median duration of a skill's past single-answer runs here (else a rough guess per skill); the studio's progress percent is elapsed time against it, capped below 100% until the answer arrives. |
| **Variant** | A trial version of a reel already posted: hook, pacing, audio, subtitle or reshare. Made locally, then queued as a trial reel with the source's caption. |
| **Source video** | The reel's own file: uploaded by the user to data/sources, or downloaded once from `media_url` (Instagram omits it for reels with library music). |
| **Hook variant** | The three seconds Claude picks from one frame per second, moved to the front; the sound keeps running from the start. |
| **Reshare** | The reel shrunk onto a blurred, darkened copy of itself on a 1080×1920 canvas, so Instagram does not see a duplicate. |
| **Text image** | A transparent PNG of one subtitle or title line, drawn by tools/render-text.swift as wide as the video; ffmpeg overlays it between its start and end. |
| **Reels AI** | Claude's look at frames of the top, middle and bottom three reels of 90 days by views, then a comparison of the groups; analyses kept a week. |
| **Funnel** | A keyword in a comment starts a conversation in Direct: public answer, first message (private reply), then on the person's answer the link — or first a request to follow. Test or live mode; active or paused. |
| **Contact** | A person a funnel caught: their comment, Direct id once known, stage (dm_sent → awaiting_follow → delivered) and every event. One per funnel and comment. |
| **Test mode** | A funnel that catches comments and notes what it would send ("Тест, не отправлено: …") without sending; replies are simulated. New funnels start in it. |
| **Private reply** | A Direct message sent in reply to a comment (`recipient.comment_id`); it reveals the person's Direct id. Instagram allows a link only after the person writes back. |
| **Follow gate** | The link goes only to followers (`is_user_follow_business`); when Instagram cannot tell, the link goes out. |
| **Lane** | One skill's run in the AI studio: draft, progress, answer, follow-ups. Lanes run in parallel and outlive the page; a run still on the server reappears after a reload. |
| **Closed day** | A day whose follows and unfollows ended more than eight days ago; Instagram no longer changes it, so it is kept for good. |
| **Hook candidates** | Up to eight moments ffmpeg finds promising (each shot's start, then the most colourful and moving windows); Claude picks the opening among them. |
| **Rhythm** | A library track as librosa measures it: tempo (BPM), beat times and loudness every 0.1 s (`src/domain/rhythm.ts`). |
| **Best start** | Where a reel's new sound begins in a track: on a beat where the whole reel fits, scored by the reel's loudness, the rise into it (the drop) and how many of the reel's cuts land within 0.07 s of a beat. |
| **Lossless cut** | A piece of a video copied with `ffmpeg -c copy`, without re-encoding: fast and unchanged, but it can only start on a keyframe. |
| **Keyframe** | A frame the video can be decoded from on its own; a lossless piece starts on the keyframe at or before the asked time. DJI clips have one a second. |
| **Footage folder** | A folder of long source videos (a copy of the drone's card) the Cut tab reads from; nothing outside these and the uploads is served. |
| **LosslessCut handoff** | A clip opened in the LosslessCut app with the pieces marked (a `-proj.llc` project next to a link to the clip in `data/cuts`); its export comes back to the uploads over its HTTP API. |
