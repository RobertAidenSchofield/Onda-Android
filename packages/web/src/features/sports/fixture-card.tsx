import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiTv } from 'react-icons/bi';
import { cn } from '@aiostreams/ui/core/styling';
import { clockTime } from '@/lib/format';
import { hasScore } from './match-badge';
import type { FixtureTeam, SportsFixture } from './sports';

/** A colour as a card wash: the Apple app's 30%, over the dark card. */
const TINT_OPACITY = 0.3;
const NEUTRAL = 'rgba(148, 163, 184, 0.3)';

function rgb(hex: string | undefined): [number, number, number] | null {
  const clean = hex?.replace('#', '').trim();
  if (!clean || !/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(clean)) return null;
  return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16)) as [
    number,
    number,
    number,
  ];
}

/**
 * A team's colour as a wash, or the neutral one where it is too light to keep
 * white text readable (contrast under 3:1) or too dark to show, as the Apple
 * app's `TeamPalette` decides.
 */
export function teamTint(team: FixtureTeam | undefined, opacity = TINT_OPACITY): string {
  for (const hex of [team?.color, team?.alternateColor]) {
    const c = rgb(hex);
    if (!c) continue;
    const [r, g, b] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (1.05 / (luminance + 0.05) < 3 || luminance < 0.02) continue;
    return `rgba(${c.join(', ')}, ${opacity})`;
  }
  return opacity === TINT_OPACITY ? NEUTRAL : `rgba(148, 163, 184, ${opacity})`;
}

/** A diagonal home → away wash, over the card's dark base. */
export const fixtureWash = (fixture: SportsFixture, opacity?: number) =>
  `linear-gradient(135deg, ${teamTint(fixture.home, opacity)}, ${teamTint(fixture.away, opacity)}), rgba(0, 0, 0, 0.55)`;

export function TeamCrest({
  team,
  className,
}: {
  team: FixtureTeam | undefined;
  className?: string;
}) {
  const [failed, setFailed] = React.useState(false);
  if (team?.logo && !failed)
    return (
      <img
        src={team.logo}
        alt=""
        className={cn('object-contain', className)}
        onError={() => setFailed(true)}
      />
    );
  return (
    <span
      className={cn(
        'flex items-center justify-center rounded-full bg-white/10 text-sm font-bold text-white/70',
        className
      )}
    >
      {team?.abbreviation ?? team?.shortName?.slice(0, 3) ?? ''}
    </span>
  );
}

/** "LIVE" in red, as on Apple TV. */
export function LiveTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-bold uppercase leading-none text-white',
        className
      )}
    >
      <Trans>Live</Trans>
    </span>
  );
}

/** The day and time of a kickoff away from today, else only its time. */
/**
 * The Apple TV fixture card: the two crests with the kickoff or the score
 * between them, a glance from across the room. Team names are on the game's
 * own screen. `channels` marks a game the guide carries.
 */
export function FixtureCard({
  fixture,
  hideScores,
  showLeague = true,
  channels = 0,
  onSelect,
}: {
  fixture: SportsFixture;
  hideScores?: boolean;
  /** Off in a rail that is already one league, where the crest repeats its heading. */
  showLeague?: boolean;
  channels?: number;
  onSelect(): void;
}) {
  const scored = !hideScores && hasScore(fixture);
  const home = fixture.home?.shortName ?? '';
  const away = fixture.away?.shortName ?? '';
  return (
    <button
      type="button"
      data-ui="fixture-card"
      data-state={fixture.state}
      aria-label={t`${home} versus ${away}`}
      onClick={onSelect}
      className="flex h-40 w-64 flex-none flex-col rounded-2xl px-4 py-3.5 text-white outline-none ring-1 ring-white/10 transition-transform focus-visible:scale-[1.06] focus-visible:ring-4 focus-visible:ring-white"
      style={{ background: fixtureWash(fixture) }}
    >
      <span className="flex min-h-6 w-full items-center gap-2">
        {showLeague &&
          (fixture.leagueLogo ? (
            <img src={fixture.leagueLogo} alt="" className="size-6 object-contain" />
          ) : (
            <span className="text-sm font-semibold text-white/60">{fixture.leagueName}</span>
          ))}
        {channels > 0 && (
          <BiTv aria-label={t`On your channels`} className="text-base text-white/70" />
        )}
        <span className="ms-auto">
          {fixture.state === 'live' && <LiveTag />}
          {fixture.state === 'final' && (
            <span className="text-xs font-bold uppercase text-white/70">
              {fixture.statusText || <Trans>Final</Trans>}
            </span>
          )}
          {fixture.state === 'postponed' && (
            <span className="text-xs font-bold text-white/70">PP</span>
          )}
        </span>
      </span>
      <span className="flex w-full flex-1 items-center">
        <span className="flex flex-1 justify-center">
          <TeamCrest team={fixture.home} className="size-16" />
        </span>
        <span className="flex w-24 flex-none flex-col items-center">
          {scored ? (
            <span className="text-3xl font-bold tabular-nums">
              {fixture.home?.score ?? 0}–{fixture.away?.score ?? 0}
            </span>
          ) : fixture.state === 'scheduled' ? (
            // The rail's heading names the day.
            <span className="whitespace-nowrap text-center text-lg font-semibold tabular-nums">
              {clockTime(fixture.startMs)}
            </span>
          ) : (
            <span className="text-2xl font-semibold text-white/70">
              <Trans>vs</Trans>
            </span>
          )}
          {fixture.state === 'live' && (
            <span className="mt-0.5 max-w-full truncate text-xs font-semibold text-red-300">
              {fixture.clock || fixture.statusText}
            </span>
          )}
        </span>
        <span className="flex flex-1 justify-center">
          <TeamCrest team={fixture.away} className="size-16" />
        </span>
      </span>
    </button>
  );
}
