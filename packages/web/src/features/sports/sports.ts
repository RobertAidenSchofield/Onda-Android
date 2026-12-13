import React from 'react';
import { useQueries } from '@tanstack/react-query';
import { storage } from '@/lib/storage';
import { createLive, useLive } from '@/lib/live-value';

export interface SportsLeague {
  id: string;
  name: string;
  shortName: string;
  sport: string;
  slug: string;
}

export const SPORTS_LEAGUES: SportsLeague[] = [
  { id: 'eng.1', name: 'Premier League', shortName: 'EPL', sport: 'soccer', slug: 'eng.1' },
  { id: 'uefa.champions', name: 'Champions League', shortName: 'UCL', sport: 'soccer', slug: 'uefa.champions' },
  { id: 'esp.1', name: 'La Liga', shortName: 'La Liga', sport: 'soccer', slug: 'esp.1' },
  { id: 'ita.1', name: 'Serie A', shortName: 'Serie A', sport: 'soccer', slug: 'ita.1' },
  { id: 'ger.1', name: 'Bundesliga', shortName: 'Bundesliga', sport: 'soccer', slug: 'ger.1' },
  { id: 'usa.1', name: 'MLS', shortName: 'MLS', sport: 'soccer', slug: 'usa.1' },
  { id: 'nba', name: 'NBA', shortName: 'NBA', sport: 'basketball', slug: 'nba' },
  { id: 'nfl', name: 'NFL', shortName: 'NFL', sport: 'football', slug: 'nfl' },
  { id: 'nhl', name: 'NHL', shortName: 'NHL', sport: 'hockey', slug: 'nhl' },
  { id: 'mlb', name: 'MLB', shortName: 'MLB', sport: 'baseball', slug: 'mlb' },
  { id: 'ufc', name: 'UFC', shortName: 'UFC', sport: 'mma', slug: 'ufc' },
  { id: 'f1', name: 'Formula 1', shortName: 'F1', sport: 'racing', slug: 'f1' },
];

const DEFAULT_FOLLOWS = ['eng.1', 'uefa.champions', 'nba', 'nfl', 'nhl'];
const FOLLOWS_KEY = 'onda-sports-follows';
const HIDE_SCORES_KEY = 'onda-sports-hide-scores';

export interface FixtureTeam {
  /** ESPN's id for the team, within its league. */
  id?: string;
  name: string;
  shortName: string;
  abbreviation?: string;
  logo?: string;
  /** The team's colours, as hex without the `#`. */
  color?: string;
  alternateColor?: string;
  score?: string;
  winner?: boolean;
}

/**
 * Where a game stands, as the Apple app has it: `postponed` covers a game
 * postponed, cancelled or abandoned, whatever ESPN's coarse state says.
 */
export type FixtureState = 'scheduled' | 'live' | 'final' | 'postponed';

export interface SportsFixture {
  id: string;
  leagueId: string;
  leagueName: string;
  leagueLogo?: string;
  name: string;
  startMs: number;
  state: FixtureState;
  /** ESPN's short line: "2nd Half - 67'", "Final", "Final/OT", "Postponed". */
  statusText: string;
  /** The game clock while it is live ("67'", "4:12"), where ESPN gives one. */
  clock?: string;
  period?: number;
  home?: FixtureTeam;
  away?: FixtureTeam;
  broadcasts: string[];
}

interface EspnTeam {
  id?: string;
  displayName?: string;
  shortDisplayName?: string;
  abbreviation?: string;
  logo?: string;
  color?: string;
  alternateColor?: string;
}

interface EspnStatus {
  displayClock?: string;
  period?: number;
  type?: {
    name?: string;
    state?: string;
    completed?: boolean;
    detail?: string;
    shortDetail?: string;
    description?: string;
  };
}

interface EspnEvent {
  id?: string;
  name?: string;
  date?: string;
  competitions?: Array<{
    broadcasts?: Array<{ names?: string[] }>;
    competitors?: Array<{
      homeAway?: string;
      score?: string | { displayValue?: string };
      winner?: boolean;
      team?: EspnTeam;
    }>;
    status?: EspnStatus;
  }>;
  status?: EspnStatus;
}

/** Status names that stop a game, whatever its coarse state. */
const STOPPAGES = /POSTPONED|CANCELED|CANCELLED|ABANDONED|SUSPENDED|FORFEIT/;

function stateOf(status: EspnStatus | undefined): FixtureState {
  const type = status?.type;
  if (STOPPAGES.test(type?.name ?? '')) return 'postponed';
  if (!type?.name && /postponed|canceled|cancelled|abandoned/i.test(type?.detail ?? ''))
    return 'postponed';
  if (type?.state === 'in') return 'live';
  // Only an explicit `false` marks a game that ended without being played out.
  if (type?.state === 'post') return type.completed === false ? 'postponed' : 'final';
  return 'scheduled';
}

const scoreOf = (score: string | { displayValue?: string } | undefined) =>
  typeof score === 'string' ? score : score?.displayValue;

/** A league's games over `months` (`YYYYMM`), fetched whole as the Apple app does. */
/** The crest drawn for dark backgrounds, where ESPN has one: the app is dark. */
const leagueLogo = (logos?: Array<{ href?: string; rel?: string[] }>) =>
  (logos?.find((l) => l.rel?.includes('dark')) ?? logos?.[0])?.href;

async function fetchLeagueFixtures(
  league: SportsLeague,
  months: string[]
): Promise<SportsFixture[]> {
  const pages = await Promise.all(
    months.map(async (month) => {
      const url = `https://site.api.espn.com/apis/site/v2/sports/${league.sport}/${league.slug}/scoreboard?dates=${month}&limit=1000`;
      const response = await fetch(url);
      if (!response.ok) return { events: [] as EspnEvent[], logo: undefined };
      const data = (await response.json()) as {
        events?: EspnEvent[];
        leagues?: Array<{ logos?: Array<{ href?: string; rel?: string[] }> }>;
      };
      return { events: data.events ?? [], logo: leagueLogo(data.leagues?.[0]?.logos) };
    })
  );
  const logo = pages.find((p) => p.logo)?.logo;
  const byId = new Map<string, SportsFixture>();
  for (const ev of pages.flatMap((p) => p.events)) {
    const comp = ev.competitions?.[0];
    const competitors = comp?.competitors ?? [];
    const homeRaw = competitors.find((c) => c.homeAway === 'home') ?? competitors[0];
    const awayRaw = competitors.find((c) => c.homeAway === 'away') ?? competitors[1];
    const toTeam = (c: typeof homeRaw): FixtureTeam | undefined =>
      c?.team
        ? {
            id: c.team.id,
            name: c.team.displayName ?? c.team.shortDisplayName ?? '',
            shortName:
              c.team.shortDisplayName ?? c.team.abbreviation ?? c.team.displayName ?? '',
            abbreviation: c.team.abbreviation,
            logo: c.team.logo,
            color: c.team.color,
            alternateColor: c.team.alternateColor,
            score: scoreOf(c.score),
            winner: c.winner,
          }
        : undefined;
    const status = comp?.status ?? ev.status;
    const id = `${league.id}:${ev.id ?? ev.name}`;
    byId.set(id, {
      id,
      leagueId: league.id,
      leagueName: league.shortName,
      leagueLogo: logo,
      name: ev.name ?? league.name,
      startMs: ev.date ? Date.parse(ev.date) : Date.now(),
      state: stateOf(status),
      statusText: status?.type?.shortDetail ?? status?.type?.description ?? '',
      clock: status?.displayClock?.trim() || undefined,
      period: status?.period,
      home: toTeam(homeRaw),
      away: toTeam(awayRaw),
      broadcasts: (comp?.broadcasts ?? []).flatMap((b) => b.names ?? []),
    });
  }
  return [...byId.values()];
}

const DAY_MS = 86_400_000;
const monthKey = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * The months covering yesterday to a week ahead: Upcoming looks a week out,
 * and Yesterday may fall in the month before.
 */
export function monthsToFetch(now = Date.now()): string[] {
  return [...new Set([now - DAY_MS, now, now + 7 * DAY_MS].map(monthKey))];
}

/** Live first, then upcoming, then over, then called off. */
export const stateRank = (s: FixtureState) =>
  s === 'live' ? 0 : s === 'scheduled' ? 1 : s === 'final' ? 2 : 3;

/** The order games show in: live first, then by kickoff. */
export const displayOrder = (a: SportsFixture, b: SportsFixture) =>
  stateRank(a.state) - stateRank(b.state) || a.startMs - b.startMs;

// Shared, so hiding scores on one screen hides them on every other.
const follows = createLive<string[]>(
  (() => {
    const saved = storage.get<string[]>(FOLLOWS_KEY);
    return saved && saved.length > 0 ? saved : DEFAULT_FOLLOWS;
  })()
);
const hidden = createLive<boolean>(storage.get<boolean>(HIDE_SCORES_KEY) ?? false);

export function useSportsPreferences() {
  const followed = useLive(follows);
  const hideScores = useLive(hidden);
  const toggleLeague = React.useCallback((id: string) => {
    const prev = follows.get();
    const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
    const safe = next.length > 0 ? next : prev;
    storage.set(FOLLOWS_KEY, safe);
    follows.set(safe);
  }, []);
  const toggleHideScores = React.useCallback(() => {
    const next = !hidden.get();
    storage.set(HIDE_SCORES_KEY, next);
    hidden.set(next);
  }, []);
  return { followed, toggleLeague, hideScores, toggleHideScores };
}

/** Polled every minute while one of a league's games is live, else every ten. */
const LIVE_POLL_MS = 60_000;
const IDLE_POLL_MS = 10 * 60_000;

export function useScoreboards(leagueIds: string[]) {
  const leagues = React.useMemo(
    () => SPORTS_LEAGUES.filter((l) => leagueIds.includes(l.id)),
    [leagueIds]
  );
  const months = monthsToFetch().join(',');
  const results = useQueries({
    queries: leagues.map((league) => ({
      queryKey: ['onda-sports', league.id, months],
      queryFn: () => fetchLeagueFixtures(league, months.split(',')),
      staleTime: 45_000,
      refetchInterval: (query: { state: { data?: SportsFixture[] } }) =>
        query.state.data?.some((f) => f.state === 'live') ? LIVE_POLL_MS : IDLE_POLL_MS,
      retry: 1,
    })),
  });

  const isLoading = results.some((r) => r.isLoading);
  // Each league's array is replaced only when its data changes.
  const updated = results.map((r) => r.dataUpdatedAt).join(',');
  const fixtures = React.useMemo(
    () => results.flatMap((r) => r.data ?? []).sort(displayOrder),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `updated` says when any league's data changed
    [updated, leagues]
  );

  const refetchAll = React.useCallback(() => {
    results.forEach((r) => void r.refetch());
  }, [results]);

  return { fixtures, isLoading, refetchAll };
}
