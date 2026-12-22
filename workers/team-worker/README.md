# team-worker

Source for the Worker v2 contract: `GET /health`, `GET /catalog[/<league>]`, `GET /streams?team=<key>[&event=<id>]`, `POST /get-video`, `POST /run-status`, `POST /run-progress`, `POST /run-entry` and `GET /demand`, plus the prefetch cron. The contract, codes and limits are in `Docs/Production/ModularTeams.md` under Worker v2.

- `src/index.js` is the Cloudflare entry. It exports the handler and the two Durable Object classes.
- `src/app.js` holds the routes and the order of checks. `catalog.js`, `streams.js`, `events.js`, `gates.js` and `github.js` are pure modules that run under plain Node.
- `src/durable.js` holds the `TeamGate` and `GlobalGate` shells and imports `cloudflare:workers`, so the Node tests do not load it.
- `/get-video` checks the app key before any GitHub, ESPN or statsapi call. Shape checks run first; the catalog entry and sport are checked right after the key.
- `src/prefetch.js` is the cron tick: it ranks team and sport pairs by decayed Get video requests, keeps their schedules, and starts runs through the same gates as a phone. `index.js` exports `scheduled` for the `[triggers]` cron in `wrangler.toml`; `PREFETCH_TOP_TEAMS` sets how many pairs it watches.
- Prefetch runs do not count toward `GAME_DISPATCH_MAX`; they stop at 4 attempts of their own per game, and an attempt whose run could not start is given back. At the cap, `game_limit` answers the time left until one hour after the last counted run, when one more is allowed.
- Two unreported runs of one game hold back a third for up to 10 minutes with `in_progress`, because GitHub would cancel the pending one. The hold is per game: a team's two games on one day share the workflow's queue and are not covered.
- `app.js` and `prefetch.js` import the pipeline's pure modules (`candidateCheck.mjs`, `teamSpec.mjs`, `schedule/*.mjs`) from `scripts/stream-pipeline/lib`, so the early entry and the schedules follow the pipeline's own rules. Wrangler bundles them; they must stay free of Node imports.
- `/run-status`, `/run-progress` and `/run-entry` take the hex HMAC-SHA256 of the exact body in header `X-Signature`, and an `at` field (epoch seconds, epoch milliseconds or ISO 8601) within 300 s. A team outside the catalog is refused before any Durable Object call.
- Without Durable Object bindings, the same gates run in memory per isolate with the same limits. A bound Durable Object that fails on a key attempt or a reservation answers `503 busy`. Without the `READ_LIMITER` binding, or when it fails, reads use a per-isolate count of 120 per 60 s per IP.

## Tests

```powershell
node --test "workers/team-worker/test/*.test.mjs"
```

The tests use a fake GitHub, ESPN and statsapi and need no Cloudflare account. `test/world.mjs` holds the fixtures, in the shape `scripts/team-catalog/build.mjs` writes.

## Deploy

`.github/workflows/worker-deploy.yml`, started by hand. `target=staging` deploys `guardians-get-video-staging`; `target=production` replaces `guardians-get-video`. Staging deploys with `GLOBAL_DISPATCH_PER_HOUR` set to 0, so a press there stops at `503 busy` after the key, catalog and window checks and never dispatches. Secrets go up before the code. `[vars]` come from `wrangler.toml`, so a limit change is an edit there and a redeploy.

| Worker secret | From repository secret |
|---|---|
| `APP_KEY` | `EXPO_PUBLIC_DANNER_APP_KEY`, refused unless its SHA-256 matches `release/app-key.sha256` or `rotate_key` is set |
| `APP_KEY_PREVIOUS` | Optional `APP_KEY_PREVIOUS`, changed only with `rotate_key`; an empty repository secret deletes it from the Worker |
| `RUN_STATUS_KEY` | `RUN_STATUS_KEY` |
| `RUN_PROGRESS_KEY` | `RUN_PROGRESS_KEY` |
| `GITHUB_TOKEN` | `WORKER_GITHUB_PAT` |

The workflow also uses `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
