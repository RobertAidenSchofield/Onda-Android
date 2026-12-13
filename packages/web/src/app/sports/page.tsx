import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiHide, BiRefresh, BiShow, BiTrophy } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { cn } from '@aiostreams/ui/core/styling';
import { PAGE_TOP, PageHeader } from '@/components/shell/page';
import { PillTabs } from '@/components/pill-tabs';
import { dayLabel } from '@/lib/format';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useSession } from '@/lib/jellyfin/session';
import { extrasOf, playIptv, useIptvLive } from '@/features/live-tv/iptv-live';
import { noteChannelPlayed } from '@/features/live-tv/live-tv';
import { FixtureCard } from '@/features/sports/fixture-card';
import { GameDetail } from '@/features/sports/game-detail';
import {
  SPORTS_LEAGUES,
  displayOrder,
  useScoreboards,
  useSportsPreferences,
  type SportsFixture,
} from '@/features/sports/sports';

type Segment = 'yesterday' | 'today' | 'upcoming';

const DAY_MS = 86_400_000;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** The span a segment covers, as the Apple app's hub has it. */
function rangeOf(segment: Segment, now: number): [number, number] {
  const today = midnight(now);
  if (segment === 'yesterday') return [today - DAY_MS, today];
  if (segment === 'today') return [today, today + DAY_MS];
  return [now, today + 7 * DAY_MS];
}

interface Group {
  id: string;
  title: string;
  logo?: string;
  fixtures: SportsFixture[];
  oneLeague: boolean;
}

function dayTitle(at: number, now: number): string {
  const day = midnight(at);
  const today = midnight(now);
  if (day === today) return t`Today`;
  if (day === today + DAY_MS) return t`Tomorrow`;
  return dayLabel(new Date(at).toISOString());
}

/** Upcoming by day; Yesterday and Today by league, in the order followed. */
function groupsOf(
  fixtures: SportsFixture[],
  segment: Segment,
  followed: string[],
  now: number
): Group[] {
  if (segment === 'upcoming') {
    const byDay = new Map<number, SportsFixture[]>();
    for (const f of fixtures) {
      const day = midnight(f.startMs);
      byDay.set(day, [...(byDay.get(day) ?? []), f]);
    }
    return [...byDay.entries()]
      .sort(([a], [b]) => a - b)
      .map(([day, list]) => ({
        id: `day-${day}`,
        title: dayTitle(day, now),
        fixtures: list.sort(displayOrder),
        oneLeague: false,
      }));
  }
  return followed.flatMap((id) => {
    const list = fixtures.filter((f) => f.leagueId === id).sort(displayOrder);
    const league = SPORTS_LEAGUES.find((l) => l.id === id);
    return list.length && league
      ? [{ id, title: league.name, logo: list[0].leagueLogo, fixtures: list, oneLeague: true }]
      : [];
  });
}

/**
 * Match Scores as Apple TV lays them out: Yesterday, Today and Upcoming, the
 * followed leagues' games in rails with live ones first, and each game opening
 * on the channels whose guide carries it.
 */
export function SportsPage() {
  const { user } = useSession();
  const { followed, toggleLeague, hideScores, toggleHideScores } = useSportsPreferences();
  const { fixtures, isLoading, refetchAll } = useScoreboards(followed);
  const live = useIptvLive(fixtures);
  const [segment, setSegment] = React.useState<Segment>('today');
  const [editing, setEditing] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const now = Date.now();

  const [from, to] = rangeOf(segment, now);
  const shown = fixtures.filter(
    (f) => (f.startMs >= from && f.startMs < to) || (segment !== 'yesterday' && f.state === 'live')
  );
  const groups = groupsOf(shown, segment, followed, now);
  const open = openId ? (fixtures.find((f) => f.id === openId) ?? null) : null;
  const liveCount = fixtures.filter((f) => f.state === 'live').length;

  const watch = (channel: BaseItemDto) => {
    const url = extrasOf(channel)?.url;
    if (!url) return;
    noteChannelPlayed(user.Id!, channel.Id!);
    setOpenId(null);
    playIptv(url, channel.Name ?? '');
  };

  return (
    <div
      data-ui="sports"
      className={cn(
        'relative z-[1] flex min-h-screen flex-col gap-6 px-4 pb-24 lg:pe-10 lg:ps-0',
        PAGE_TOP
      )}
    >
      <PageHeader
        title={<Trans>Match Scores</Trans>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <PillTabs
              name="sports-segment"
              options={[
                { value: 'yesterday' as const, label: t`Yesterday` },
                {
                  value: 'today' as const,
                  label: t`Today`,
                  note: liveCount ? t`${liveCount} live` : undefined,
                },
                { value: 'upcoming' as const, label: t`Upcoming` },
              ]}
              value={segment}
              onChange={setSegment}
            />
            <Button
              size="sm"
              intent="gray-subtle"
              rounded
              leftIcon={hideScores ? <BiShow className="text-lg" /> : <BiHide className="text-lg" />}
              onClick={toggleHideScores}
            >
              {hideScores ? <Trans>Show scores</Trans> : <Trans>Hide scores</Trans>}
            </Button>
            <Button
              size="sm"
              intent={editing ? 'white' : 'gray-subtle'}
              rounded
              leftIcon={<BiTrophy className="text-lg" />}
              onClick={() => setEditing((v) => !v)}
            >
              <Trans>Leagues</Trans>
            </Button>
            <Button
              size="sm"
              intent="gray-subtle"
              rounded
              loading={isLoading}
              leftIcon={<BiRefresh className="text-lg" />}
              onClick={refetchAll}
            >
              <Trans>Refresh</Trans>
            </Button>
          </div>
        }
      />

      {editing && (
        <div className="flex flex-wrap gap-2 rounded-2xl bg-white/[0.05] p-4">
          {SPORTS_LEAGUES.map((league) => {
            const on = followed.includes(league.id);
            return (
              <Button
                key={league.id}
                size="sm"
                rounded
                intent={on ? 'white' : 'gray-subtle'}
                aria-pressed={on}
                onClick={() => toggleLeague(league.id)}
              >
                {league.name}
              </Button>
            );
          })}
        </div>
      )}

      {groups.length === 0 ? (
        <p className="py-24 text-center text-lg text-[--muted]">
          {isLoading ? <Trans>Loading games…</Trans> : <Trans>No games</Trans>}
        </p>
      ) : (
        groups.map((group) => (
          <section key={group.id} data-ui="sports-rail" className="flex flex-col gap-3">
            <h2 className="flex items-center gap-2 text-sm font-bold text-[--muted]">
              {group.logo && <img src={group.logo} alt="" className="size-5 object-contain" />}
              {group.title}
            </h2>
            <div className="-mx-2 flex gap-5 overflow-x-auto px-2 py-2 [scrollbar-width:none]">
              {group.fixtures.map((fixture) => (
                <FixtureCard
                  key={fixture.id}
                  fixture={fixture}
                  hideScores={hideScores}
                  showLeague={!group.oneLeague}
                  channels={live.channelsFor(fixture).length}
                  onSelect={() => setOpenId(fixture.id)}
                />
              ))}
            </div>
          </section>
        ))
      )}

      <GameDetail
        fixture={open}
        channels={open ? live.channelsFor(open) : []}
        hideScores={hideScores}
        onWatch={watch}
        onClose={() => setOpenId(null)}
      />
    </div>
  );
}
