// Postponed, canceled and suspended games, from trimmed statsapi and ESPN responses.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { teamGameFromEspnEvent } from '../../app/leagues/espn/game.ts';
import { ESPN_ADAPTER_ROWS } from '../../app/leagues/espn/rows.ts';
import { teamGameFromMlb } from '../../app/leagues/mlb/game.ts';
import { GUARDIANS_TILE } from '../../app/selection/presets.ts';
import { snapshotFromGames } from '../../app/team/engine/featured.ts';
import { snapshotWithPreservedBoards } from '../../app/team/engine/liveMerge.ts';
import { scoreHeaderFor } from '../../app/team/engine/scoreHeader.ts';
import { isVideoWindowOpen } from '../../app/team/engine/videoWindow.ts';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const mlb = fixture('mlb-doubleheaders.json');
const espn = fixture('espn-called-off.json');

const LIVE = { abstractGameState: 'Live', codedGameState: 'I', detailedState: 'In Progress', statusCode: 'I' };
const SCHEDULED = { abstractGameState: 'Preview', codedGameState: 'S', detailedState: 'Scheduled', statusCode: 'S' };
const RED_SOX = { statsapi: { leagueId: 103, teamId: 111 } };

const scores = (game) => scoreHeaderFor(game, 'Team', 0).rows.map((row) => row.score);
const espnGame = (key, { espnId, event }) =>
  teamGameFromEspnEvent(
    event,
    ESPN_ADAPTER_ROWS.find((row) => row.key === key),
    { espnId },
    2,
  );

// A screen left open from the postponement into the makeup day shows the makeup. MLB gives both
// entries one gamePk and the makeup's official date, so they share a key.
{
  const [postponed, makeup] = mlb.makeup.map((raw) => teamGameFromMlb(raw, GUARDIANS_TILE.team));
  assert.equal(postponed.key, makeup.key);
  const wrap = (game) => ({ featuredGames: [game], records: {}, statuses: {}, upcomingGames: [] });
  const startMs = new Date(makeup.gameDate).getTime();
  let shown = wrap(postponed);
  for (const status of [SCHEDULED, LIVE]) {
    const next = teamGameFromMlb({ ...mlb.makeup[1], status }, GUARDIANS_TILE.team);
    shown = snapshotWithPreservedBoards(shown, wrap(next), [], startMs, startMs);
    assert.equal(shown.featuredGames[0].abstractState, status.abstractGameState);
    assert.equal(shown.featuredGames[0].status, status.detailedState);
    assert.equal(isVideoWindowOpen(shown.featuredGames[0], startMs), true);
  }

  // The same entry still never moves backwards on a schedule that lags.
  const lagging = { ...postponed, abstractState: 'Preview', status: 'Scheduled' };
  assert.equal(
    snapshotWithPreservedBoards(wrap(postponed), wrap(lagging), []).featuredGames[0].status,
    'Postponed',
  );

  assert.deepEqual(scores(postponed), [undefined, undefined]);
}

// A called-off game shows no score, and neither does a suspended one that never had a score.
{
  const canceled = espnGame('ncaa/mens-basketball', espn.canceled);
  assert.equal(canceled.status, 'Canceled');
  assert.deepEqual(scores(canceled), [undefined, undefined]);
  assert.deepEqual(scores({ ...canceled, opponentScore: 20, teamScore: 31 }), [undefined, undefined]);

  const suspended = espnGame('ncaa/womens-basketball', espn.suspended);
  assert.equal(suspended.status, 'Suspended');
  assert.deepEqual(scores(suspended), [undefined, undefined]);
  assert.deepEqual(scores({ ...suspended, opponentScore: 20, teamScore: 31 }), [20, 31]);
  // MLB keeps a suspended game Live, so its 0-0 is a real score.
  assert.deepEqual(scores({ ...suspended, abstractState: 'Live' }), [0, 0]);
}

// On a pro tile a called-off game gives the card to the game that was or will be played that day.
{
  const originalTimeZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const [final, postponed] = mlb.split
      .map((raw) => teamGameFromMlb(raw, RED_SOX))
      .sort((first, second) => first.gameNumber - second.gameNumber);
    assert.equal(postponed.status, 'Postponed');
    const now = new Date('2025-05-23T22:00:00-04:00');
    const evening = snapshotFromGames([final, postponed], {}, { now });
    assert.deepEqual(evening.featuredGames, [final]);
    assert.deepEqual(evening.upcomingGames, [postponed]);

    const canceledFirst = { ...final, status: 'Cancelled' };
    const second = { ...postponed, abstractState: 'Preview', status: 'Scheduled' };
    assert.deepEqual(
      snapshotFromGames([canceledFirst, second], {}, { now }).featuredGames,
      [second],
    );
    assert.deepEqual(snapshotFromGames([postponed], {}, { now }).featuredGames, [postponed]);
  } finally {
    if (originalTimeZone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTimeZone;
    }
  }
}
