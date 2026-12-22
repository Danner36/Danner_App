# stream-pipeline

Finds a playable stream for one catalog team's game and publishes it to `streams/<league>/<espnId>.json` (`Docs/Production/ModularTeams.md`, Backend). Workflow `Stream pipeline` (`.github/workflows/stream-pipeline.yml`) runs it on dispatch type `team-get-video` and on Run workflow.

- `extract` job: read-only token, no stored git credentials. `run.mjs --check-request` checks `TEAM_KEY`, `TEAM_SPORT` and `EVENT_ID` against the checkout catalog before any secret or fetch; `--write-config` masks every source URL, origin and host in `STREAM_PIPELINE_CONFIG` and writes it under `$RUNNER_TEMP`; `--check-config` applies the bounds. `run.mjs` then reads the schedule and tries the listing sources, and writes `candidate.json`, the entry or an outcome code, to artifact `candidate-<run id>`. It posts `source_start` and `found` to `POST /run-progress`, signed with `RUN_PROGRESS_KEY`, holding only `k` and `n`.
- `publish` job: write token, no browser, no packages. `publish.mjs` re-checks the request and every field of the candidate against the catalog and the provider table, rebuilds the player URL from validated parts (`lib/playerUrl.mjs`), derives the path from the key and an MLB game's resumed state from statsapi, makes one commit, posts the final code to `POST /run-status` signed with `RUN_STATUS_KEY` (not on a dry run or a run without an event id), and uploads `pipeline-result.json`.
- A candidate can claim `found`, a failure code, a schedule stop (`blocked`, `game_over`, `no_game`, `too_early`) or `entry_exists`. `publish.mjs` alone produces `published`, `unchanged`, `video_ready` (after reading the branch) and `dry_run`; any other claim is `extract_failed`.
- A run that names an event serves that event; a manual run with a blank `event` takes today's game by the featured-game tiers.
- `config.defaults.json` holds the `timing` and `matching` defaults; the secret merges over it. There is no in-repo fallback: an empty or missing secret fails the run. `config.example.json` shows the secret's shape.
- Link choice (`selectListingLink`): a link must hold one of the team's needles. For a school, a link in a folder of its other sports (`matching.leagues.ncaa.sports.<sport>.leagueHints`) is never this game, and the link must name the opponent; `requireOpponent: false` in the secret does not waive that. A folder two sports share is in both lists, and the opponent decides there. The opponent counts by full name, catalog spelling, mascot, or a school name of two words or more. For any team, a link that spells out another catalog team and not the opponent is refused.
- Needles: the catalog's `hrefNeedles` are alternative spellings, any one of which matches. In a `matching.teams` rule, which replaces them, every needle must match.
- `lib/extract/listing.mjs` reads player hosts and embed paths only from `lib/extract/providers.mjs`; adding a player is one row there.
- Signed bodies carry header `X-Signature` (lowercase hex HMAC-SHA256 of the raw body); `at` is seconds since the epoch.
- Logs, the step summary and both artifacts name sources only as `source 2/3 (backup-1)`. Traces and screenshots are never uploaded.

Run workflow inputs: `team` (required), `sport` (schools), `event`, `dry_run`, `force`, `source` (1-based; blank tries all).

Tests: `npm test` (fixtures, an injected extractor and fake `fetch`; no browser and no network). `STREAM_CATALOG_DIR` points the scripts at another catalog folder.
