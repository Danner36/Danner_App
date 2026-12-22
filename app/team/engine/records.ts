import type { TeamGame, TeamRecord } from './types.ts';
import { isCompletedGame } from './videoWindow.ts';

export const EMPTY_RECORD: TeamRecord = { losses: 0, ties: 0, wins: 0 };

export function recordLabel(wins: number, losses: number, ties: number): string {
  return ties > 0 ? `${wins}–${losses}–${ties}` : `${wins}–${losses}`;
}

// ESPN lists the early rounds of the FCS playoffs under the regular season and the later ones under
// the postseason, and its own record counts them all.
const FCS_PLAYOFF_NOTE = /\bfcs championship\b/i;

function countsInRecord(game: TeamGame): boolean {
  return (
    game.seasonType === 2 ||
    (game.seasonType === 3 && FCS_PLAYOFF_NOTE.test(game.notes))
  );
}

// Regular-season and FCS playoff Finals with a published score. Anything else stays out of the
// record.
export function regularSeasonRecord(games: readonly TeamGame[]): TeamRecord {
  let losses = 0;
  let ties = 0;
  let wins = 0;
  for (const game of games) {
    if (!countsInRecord(game) || !isCompletedGame(game) || !game.scoresKnown) {
      continue;
    }
    if (game.teamScore > game.opponentScore) {
      wins += 1;
    } else if (game.teamScore < game.opponentScore) {
      losses += 1;
    } else {
      ties += 1;
    }
  }
  return { losses, ties, wins };
}
