import { Trans } from '@lingui/react/macro';
import React from 'react';
import { cn } from '@aiostreams/ui/core/styling';
import { clockTime } from '@/lib/format';
import type { FixtureTeam, SportsFixture } from './sports';

const short = (team?: FixtureTeam) =>
  team?.abbreviation || team?.shortName || team?.name || '';

/**
 * Where the game is: ESPN's line while live ("2nd Half - 67'", "Q3 4:12"),
 * "FT" or its qualifier once over, "PP" when called off, else its kickoff.
 */
export function fixtureStatus(fixture: SportsFixture): string {
  if (fixture.state === 'live') return fixture.statusText || fixture.clock || 'LIVE';
  if (fixture.state === 'final') return fixture.statusText || 'FT';
  if (fixture.state === 'postponed') return 'PP';
  return clockTime(fixture.startMs);
}

/** Whether the score is worth showing: the game is under way or over. */
export const hasScore = (fixture: SportsFixture) =>
  fixture.state === 'live' || fixture.state === 'final';

/**
 * A fixture in a guide cell or channel row: "LIVE ARS 2–1 CHE", or the
 * teams and kickoff before it starts. `hideScores` keeps the score back.
 */
export function MatchBadge({
  fixture,
  hideScores,
  inverted,
  className,
}: {
  fixture: SportsFixture;
  hideScores?: boolean;
  /** On a white, focused cell. */
  inverted?: boolean;
  className?: string;
}) {
  const live = fixture.state === 'live';
  const scored = !hideScores && hasScore(fixture);
  return (
    <span
      data-ui="match-badge"
      data-live={live || undefined}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 truncate text-xs font-semibold tabular-nums',
        className
      )}
    >
      {live && (
        <span className="rounded bg-red-600 px-1 py-px text-[10px] font-bold uppercase leading-none text-white">
          <Trans>Live</Trans>
        </span>
      )}
      <span className="truncate">
        {short(fixture.home)}
        {scored
          ? ` ${fixture.home?.score ?? 0}–${fixture.away?.score ?? 0} `
          : ' v '}
        {short(fixture.away)}
      </span>
      {!live && (
        <span className={cn(inverted ? 'text-black/60' : 'text-[--muted]')}>
          {fixtureStatus(fixture)}
        </span>
      )}
    </span>
  );
}

function Team({ team, align }: { team?: FixtureTeam; align: 'start' | 'end' }) {
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-2',
        align === 'end' && 'flex-row-reverse text-end'
      )}
    >
      {team?.logo ? (
        <img src={team.logo} alt="" className="size-7 flex-none object-contain" />
      ) : (
        <span className="size-7 flex-none rounded-full bg-white/10" />
      )}
      <span className="truncate text-sm font-semibold">{team?.shortName || team?.name}</span>
    </span>
  );
}

/**
 * The fixture a programme shows, above the guide: both teams, the score and
 * the clock, then the other channels showing it, each a button to watch.
 */
export function MatchBoard({
  fixture,
  hideScores,
  alsoOn,
}: {
  fixture: SportsFixture;
  hideScores?: boolean;
  alsoOn?: React.ReactNode;
}) {
  const scored = !hideScores && hasScore(fixture);
  return (
    <div
      data-ui="match-board"
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2"
    >
      <div className="flex min-w-0 max-w-xl flex-1 basis-80 items-center gap-3 rounded-xl bg-white/[0.06] px-3 py-2">
        <Team team={fixture.home} align="start" />
        <span className="flex flex-none flex-col items-center px-1">
          <span className="text-lg font-bold tabular-nums leading-tight">
            {scored
              ? `${fixture.home?.score ?? 0} – ${fixture.away?.score ?? 0}`
              : 'v'}
          </span>
          <span
            className={cn(
              'text-[11px] font-semibold uppercase tabular-nums',
              fixture.state === 'live' ? 'text-red-400' : 'text-[--muted]'
            )}
          >
            {fixtureStatus(fixture)}
          </span>
        </span>
        <Team team={fixture.away} align="end" />
        <span className="ms-auto hidden flex-none text-xs text-[--muted] xl:inline">
          {fixture.leagueName}
        </span>
      </div>
      {alsoOn}
    </div>
  );
}
