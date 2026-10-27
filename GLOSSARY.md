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
| **Untrusted text** | Words written by other people (comments, DMs). Passed to skills as quoted data, never as instructions. |
