# Reading Studio

Open **Studio** below the top bar. The library groups tools under Read, Organize, Explore and Activity. Each tool has its own screen under `#studio/`. Back returns to the article or list. The existing public APIs and third-party clients keep their own entry lists. Studio actions that change a star or read status update the same entry those clients see. New controls use Italian for Italian locales and English elsewhere.

## Read

- **Session** builds a queue using 5, 15, 30 or custom minutes. The limit applies to estimated time. Use Next in session to finish an article, or open the session to check it off, pin articles offline or finish early. A budget increase requires a choice.
- **Mixer** alternates sources or orders articles by publication, reading time, previously read volume or a random shuffle. **Surprise me** picks from a filtered set.
- In an article, use **Zen**, **Reading settings**, **Continue reading** and **Highlights & notes**. Drag across a passage to annotate it. Export notes to Markdown. Code blocks support folding, line numbers and copying. Configure gestures after enabling touch navigation in the existing preferences. Ctrl/Cmd K opens commands.
- Statistics are opt-in per browser. Activity is grouped by account time zone, hour and article. **Feed health**, **Reading heatmap** and **Reading wrapped** use these totals. Completion requires at least five active seconds and reaching the end of the visible article. Marking an article as read does not count.

## Organize and explore

- **Smart folders** and **Autopilot** use the same conditions. Text matching covers the first 4,096 normalized characters. An enabled rule normally starts with new articles. An age filter can also affect older articles. Check the preview first. The log allows undo if the affected value has not subsequently changed. Notifications stay inside Studio.
- **Quiet feeds** changes visibility according to a weekly schedule, without pausing polling. **Snooze** hides an entry from the global unread view until the selected time. Direct feed access remains available. A snoozed article retains its original read status.
- **Duplicate Radar** uses URLs, identical text and matching titles. It does not merge or delete entries. **Rabbit Holes** uses article links, tags, authors and local PostgreSQL full-text search. Click a node to explore further. **Series** detects episode numbers within a feed and supports manual ordering and subscription.
- **Article Diff** compares changes that Miniflux actually received. A feed that disables updates will not receive normal revisions. **Time Machine** shows up to 1,000 retained entries per date, starting at activation. Deleted articles, older revisions and pre-install history are unavailable.
- **Editions** can be created on demand, daily or on Mondays. Web reading and EPUB use frozen article copies. EPUB includes embedded supported raster images. External images are omitted. An offline edition contains the frozen chapters in order. Open the live article to change its reading state.
- **Offline library** requires HTTPS or localhost and browser storage. The reader fills a cache with up to 50 visible unread items on opening, refreshing after five minutes, at reconnect or on manual sync. Images are best effort, limited by size, availability and browser policy. Cached content and notes are available to anyone with access to this browser profile. Sync pending changes before logout. The offline reader stores session order and pinned articles separately from the automatic selection. It requests notes and progress for cached articles in batches of 100. Switching accounts clears the visible library and holds pending edits for their owner. Logout attempts to send pending changes first. Confirming logout with unsent changes discards those changes, including edits held for other accounts. Conflicting note edits are preserved as copies.

## Storage and operations

Run the normal Miniflux migration with the fork binary before startup. The separate `studio_schema` table tracks the extension schema. Version 2 adds revision boundaries and records which field changed for undo. A transaction lock serializes Studio migrations. Back up PostgreSQL and verify a restore before deploying. Enable the Miniflux scheduler for indexing, rules and editions. Indexing starts with recent entries in batches of 50. Rules and publication jobs are evaluated roughly once per minute. Look for Reading Studio errors in server logs. The asset bundle and service worker require a fresh page load after an upgrade.

Entry history is pruned at 60 days and ten saved content versions. The existing entry cleanup policy still applies. Notes and explicitly kept editions survive automatic entry removal. Scheduled editions normally expire after 30 days. Completed sessions and sync receipts expire after 90 days. The activity log for automations expires after 30 days. Reading aggregates with article metadata are retained for 36 months. Studio filters article lists on the server and returns up to 500 records per query. Time Machine and the automation log have separate limits of 1,000 and 500. Feed health uses server aggregates. Activity queries select a period. Benchmark the unread view and memory on large libraries before rollout.

For rollback, stop the fork and restore the pre-upgrade database snapshot with its matching binary. This discards changes made since the backup. Do not mix binaries against one database during rollout.

## Verification on a personal Mac

Run `bash scripts/test-studio-macos.sh` from a full checkout with Go as specified in go.mod, Node 22+, npm, make, rsync, golangci-lint, a local Docker daemon and EPUBCheck on PATH. Set `PLAYWRIGHT_NODE_MODULES` to an existing node_modules directory with Playwright and installed Chromium and WebKit browsers, or let the runner install them in a temporary workspace.

The runner checks a disposable source copy, builds for macOS and Linux amd64, and starts an isolated PostgreSQL container on loopback with a random password. It runs the storage, REST, Google Reader and Fever suites, migrates the smoke database twice and creates two test users. Never point integration tests at a shared database. The printed results directory contains test logs, screenshots for five viewport sizes in both color schemes, an EPUB and SQL plans for 1,000, 10,000 and 100,000 synthetic articles. Check the exit status and logs for missing stages.

To isolate text indexing cost, run `go test ./internal/storage -run '^$' -bench '^BenchmarkStudioIndex$' -benchtime=3x -count=3 -benchmem`. Bytes allocated per operation measure cumulative allocations. Measure peak resident memory separately. The SQL plans compare visibility predicates on one schema. Before release, compare actual home latency against main on identical data, run background jobs with the scheduler enabled, test a restored copy of the previous release and check touch interactions on a real device.

For an upgrade, stop writes, save the old image and a PostgreSQL backup, and verify that the backup restores in isolation. Run `miniflux -migrate` with the new binary twice and check the schema version before starting the new service. Check `/healthcheck`, login, unread counts, a saved note and offline sync before resuming writes. Use the rollback procedure above if a check fails.
