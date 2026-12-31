# Reading Studio

The web app adds **Studio** below the top bar. The existing public APIs and third-party clients keep their own entry lists. Studio actions that change a star or read status update the same entry those clients see. New controls use Italian for Italian locales and English elsewhere.

## Read

- **Session** builds a queue using 5, 15, 30 or custom minutes. The limit applies to estimated time. Use Next in session to finish an article, or open the session to check it off, pin articles offline or finish early. A budget increase requires a choice.
- **Mixer** alternates sources or orders articles by publication, reading time, previously read volume or a random shuffle. **Surprise me** picks from a filtered set.
- In an article, use **Zen**, **Reading settings**, **Continue reading** and **Highlights & notes**. Drag across a passage to annotate it. Export notes to Markdown. Code blocks support folding, line numbers and copying. Configure gestures after enabling touch navigation in the existing preferences. Ctrl/Cmd K opens commands.
- Statistics are opt-in per browser. Activity is grouped by account time zone, hour and article. **Feed health**, **Reading heatmap** and **Reading wrapped** use these totals. Status changes alone never count as completed reading.

## Organize and explore

- **Smart folders** and **Autopilot** use the same conditions. Text matching covers the first 4,096 normalized characters. An enabled rule normally starts with new articles. An age filter can also affect older articles. Check the preview first. The log allows undo if the affected value has not subsequently changed. Notifications stay inside Studio.
- **Quiet feeds** changes visibility according to a weekly schedule, without pausing polling. **Snooze** hides an entry from the global unread view until the selected time. Direct feed access remains available. A snoozed article retains its original read status.
- **Duplicate Radar** uses URLs, identical text and matching titles. It does not merge or delete entries. **Rabbit Holes** uses article links, tags, authors and local PostgreSQL full-text search. Click a node to explore further. **Series** detects episode numbers within a feed and supports manual ordering and subscription.
- **Article Diff** compares changes that Miniflux actually received. A feed that disables updates will not receive normal revisions. **Time Machine** shows up to 1,000 retained entries per date, starting at activation. Deleted articles, older revisions and pre-install history are unavailable.
- **Editions** can be created on demand, daily or on Mondays. Web reading and EPUB use frozen article copies. EPUB includes embedded supported raster images. External images are omitted. Offline pinning uses the available live articles and may differ from the frozen edition.
- **Offline library** requires HTTPS or localhost and browser storage. The reader fills a cache with up to 50 visible unread items on opening, refreshing after five minutes, at reconnect or on manual sync. Images are best effort, limited by size, availability and browser policy. Cached content and notes are available to anyone with access to this browser profile. Sync pending changes before logout. Logout or account changes clear the local library. Conflicting note edits are preserved as copies.

## Storage and operations

Run the normal Miniflux migration with the fork binary before startup. The separate `studio_schema` table tracks the extension schema. Back up PostgreSQL and verify a restore before deploying. Enable the Miniflux scheduler for indexing, rules and editions. Indexing starts with recent entries in batches of 50. Rules and publication jobs are evaluated roughly once per minute. Look for Reading Studio errors in server logs. The asset bundle and service worker require a fresh page load after an upgrade.

Entry history is pruned at 60 days and ten saved content versions. The existing entry cleanup policy still applies. Notes and explicitly kept editions survive automatic entry removal. Scheduled editions normally expire after 30 days. Completed sessions and sync receipts expire after 90 days. The activity log for automations expires after 30 days. Reading aggregates with article metadata are retained for 36 months. Studio library views fetch account metadata in batches of 500 and combine it in the browser. Large libraries need memory and latency measurements before rollout.

For rollback, stop the fork and restore the pre-upgrade database snapshot with its matching binary. This discards changes made since the backup. Do not mix binaries against one database during rollout.

## Verification on a personal Mac

From a full checkout, run `bash scripts/test-studio-macos.sh`. The runner requires macOS, the Go toolchain from go.mod, Node 22+, npm, make, rsync, golangci-lint and a local Docker daemon. It reuses Playwright if available and otherwise installs it in the temporary workspace and downloads Chromium and WebKit. It formats a disposable copy, runs unit and integration suites, checks a second migration and exercises the browser UI. The printed results directory contains logs and the formatting diff. No live feed credentials are needed. Do not run the upstream integration make target against a shared PostgreSQL instance.

Before release, check the exported books with EPUBCheck, check restored data from the installed release, compare global unread latency and memory with 10,000 and 100,000 entries, and inspect mobile touch interactions on a real device.
