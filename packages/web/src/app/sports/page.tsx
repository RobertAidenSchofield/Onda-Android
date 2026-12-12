import React from 'react';
import { BiHide, BiPlay, BiRefresh, BiShow, BiTrophy } from 'react-icons/bi';
import { cn } from '@aiostreams/ui/core/styling';
import { PAGE_TOP, PageHeader } from '@/components/shell/page';
import { useLineup } from '@/features/live-tv/live-tv';
import { navigate, to } from '@/lib/paths';
import {
  SPORTS_LEAGUES,
  matchChannelForFixture,
  useScoreboards,
  useSportsPreferences,
  type SportsFixture,
} from '@/features/sports/sports';

type FilterTab = 'all' | 'live' | string;

export function SportsPage() {
  const { followed, toggleLeague, hideScores, toggleHideScores } =
    useSportsPreferences();
  const { fixtures, isLoading, refetchAll } = useScoreboards(followed);
  const lineup = useLineup();
  const [filter, setFilter] = React.useState<FilterTab>('all');
  const [editingLeagues, setEditingLeagues] = React.useState(false);

  const visible = React.useMemo(() => {
    if (filter === 'all') return fixtures;
    if (filter === 'live') return fixtures.filter((f) => f.state === 'live');
    return fixtures.filter((f) => f.leagueId === filter);
  }, [fixtures, filter]);

  const liveCount = React.useMemo(
    () => fixtures.filter((f) => f.state === 'live').length,
    [fixtures]
  );

  return (
    <div
      className={cn(
        'relative z-[1] flex min-h-screen flex-col gap-5 px-4 pb-24 lg:pe-10 lg:ps-0',
        PAGE_TOP
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeader title="Match Scores" />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-focus="own"
            onClick={toggleHideScores}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 text-sm font-medium text-white transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-[--ring]"
          >
            {hideScores ? <BiShow className="text-lg" /> : <BiHide className="text-lg" />}
            <span>{hideScores ? 'Show scores' : 'Hide scores'}</span>
          </button>
          <button
            type="button"
            data-focus="own"
            onClick={() => setEditingLeagues((v) => !v)}
            className={cn(
              'inline-flex h-10 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-[--ring]',
              editingLeagues
                ? 'border-[--ring] bg-white text-gray-950'
                : 'border-white/15 bg-white/10 text-white hover:bg-white/15'
            )}
          >
            <BiTrophy className="text-lg" />
            <span>Leagues</span>
          </button>
          <button
            type="button"
            data-focus="own"
            onClick={refetchAll}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 text-sm font-medium text-white transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-[--ring]"
          >
            <BiRefresh className={cn('text-lg', isLoading && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Optional League Follow Picker */}
      {editingLeagues && (
        <div className="flex flex-wrap gap-2 rounded-2xl border border-white/10 bg-white/[0.05] p-4">
          {SPORTS_LEAGUES.map((league) => {
            const active = followed.includes(league.id);
            return (
              <button
                key={league.id}
                type="button"
                data-focus="own"
                onClick={() => toggleLeague(league.id)}
                className={cn(
                  'inline-flex h-9 items-center rounded-full border px-3.5 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-[--ring]',
                  active
                    ? 'border-[--ring] bg-[rgb(var(--color-brand-500))] text-white'
                    : 'border-white/10 bg-white/5 text-gray-300 hover:text-white'
                )}
              >
                {league.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        <FilterPill
          label="All"
          active={filter === 'all'}
          onClick={() => setFilter('all')}
        />
        <FilterPill
          label={liveCount > 0 ? `Live (${liveCount})` : 'Live'}
          active={filter === 'live'}
          live={liveCount > 0}
          onClick={() => setFilter('live')}
        />
        {SPORTS_LEAGUES.filter((l) => followed.includes(l.id)).map((league) => (
          <FilterPill
            key={league.id}
            label={league.shortName}
            active={filter === league.id}
            onClick={() => setFilter(league.id)}
          />
        ))}
      </div>

      {/* Fixtures Grid */}
      {visible.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-10 text-center text-sm text-gray-400">
          {isLoading
            ? 'Loading live scoreboards…'
            : 'No matches scheduled right now for the selected filter.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((fixture) => {
            const channel = matchChannelForFixture(fixture, lineup);
            return (
              <FixtureCard
                key={fixture.id}
                fixture={fixture}
                hideScores={hideScores}
                channelName={channel?.Name ?? undefined}
                onWatch={() => {
                  if (channel?.Id) {
                    navigate(to.play(channel.Id, channel.Id));
                  } else {
                    navigate(to.live());
                  }
                }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function FilterPill({
  label,
  active,
  live,
  onClick,
}: {
  label: string;
  active: boolean;
  live?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-focus="own"
      onClick={onClick}
      className={cn(
        'inline-flex h-9 items-center gap-2 rounded-full border px-4 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-[--ring]',
        active
          ? 'border-white bg-white text-gray-950'
          : 'border-white/10 bg-white/[0.07] text-gray-300 hover:text-white'
      )}
    >
      {live && <span className="h-2 w-2 rounded-full bg-red-500" />}
      <span>{label}</span>
    </button>
  );
}

function FixtureCard({
  fixture,
  hideScores,
  channelName,
  onWatch,
}: {
  fixture: SportsFixture;
  hideScores: boolean;
  channelName?: string;
  onWatch: () => void;
}) {
  const isLive = fixture.state === 'live';
  const startLabel = new Date(fixture.startMs).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });

  return (
    <button
      type="button"
      data-focus="own"
      onClick={onWatch}
      className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.05] p-5 text-left transition-transform hover:bg-white/[0.08] focus-visible:scale-[1.02] focus-visible:border-white focus-visible:ring-2 focus-visible:ring-[--ring]"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span
          className={cn(
            'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 font-semibold',
            isLive
              ? 'bg-red-500/20 text-red-300'
              : 'bg-white/10 text-gray-300'
          )}
        >
          {isLive && <span className="h-1.5 w-1.5 rounded-full bg-red-500" />}
          <span>{fixture.statusText || startLabel}</span>
        </span>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-gray-400">
            {fixture.leagueName}
          </span>
          {(channelName || fixture.broadcasts[0]) && (
            <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[rgb(var(--color-brand-500))]/25 px-2.5 text-[11px] font-semibold text-[#C6BFFF]">
              <BiPlay className="text-sm" />
              <span className="max-w-[110px] truncate">
                {channelName ?? fixture.broadcasts[0]}
              </span>
            </span>
          )}
        </div>
      </div>

      {fixture.home || fixture.away ? (
        <div className="flex flex-col gap-2.5">
          {fixture.home && (
            <TeamRow
              name={fixture.home.name}
              logo={fixture.home.logo}
              score={hideScores || fixture.state === 'scheduled' ? undefined : fixture.home.score}
              winner={fixture.home.winner}
            />
          )}
          {fixture.away && (
            <TeamRow
              name={fixture.away.name}
              logo={fixture.away.logo}
              score={hideScores || fixture.state === 'scheduled' ? undefined : fixture.away.score}
              winner={fixture.away.winner}
            />
          )}
        </div>
      ) : (
        <div className="text-sm font-semibold text-white">{fixture.name}</div>
      )}
    </button>
  );
}

function TeamRow({
  name,
  logo,
  score,
  winner,
}: {
  name: string;
  logo?: string;
  score?: string;
  winner?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/10 p-1">
          {logo ? (
            <img src={logo} alt="" loading="lazy" className="h-full w-full object-contain" />
          ) : null}
        </div>
        <span
          className={cn(
            'truncate text-sm font-semibold',
            winner ? 'text-white' : 'text-gray-200'
          )}
        >
          {name}
        </span>
      </div>
      {score !== undefined && (
        <span className="font-mono text-base font-bold tabular-nums text-white">
          {score}
        </span>
      )}
    </div>
  );
}
