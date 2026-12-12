import React from 'react';
import { useQueries } from '@tanstack/react-query';
import { storage } from '@/lib/storage';
import type { BaseItemDto } from '@/lib/jellyfin/types';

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
  name: string;
  shortName: string;
  abbreviation?: string;
  logo?: string;
  score?: string;
  winner?: boolean;
}

export interface SportsFixture {
  id: string;
  leagueId: string;
  leagueName: string;
  name: string;
  startMs: number;
  state: 'live' | 'scheduled' | 'final';
  statusText: string;
  home?: FixtureTeam;
  away?: FixtureTeam;
  broadcasts: string[];
}

interface EspnEvent {
  id?: string;
  name?: string;
  date?: string;
  competitions?: Array<{
    broadcasts?: Array<{ names?: string[] }>;
    competitors?: Array<{
      homeAway?: string;
      score?: string;
      winner?: boolean;
      team?: {
        displayName?: string;
        shortDisplayName?: string;
        abbreviation?: string;
        logo?: string;
      };
    }>;
    status?: {
      type?: {
        state?: string;
        shortDetail?: string;
        description?: string;
      };
    };
  }>;
}

async function fetchLeagueFixtures(league: SportsLeague): Promise<SportsFixture[]> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/${league.sport}/${league.slug}/scoreboard`;
  const response = await fetch(url);
  if (!response.ok) return [];
  const data = (await response.json()) as { events?: EspnEvent[] };
  const events = data.events ?? [];
  return events.map((ev): SportsFixture => {
    const comp = ev.competitions?.[0];
    const competitors = comp?.competitors ?? [];
    const homeRaw = competitors.find((c) => c.homeAway === 'home') ?? competitors[0];
    const awayRaw = competitors.find((c) => c.homeAway === 'away') ?? competitors[1];
    const toTeam = (c: typeof homeRaw): FixtureTeam | undefined =>
      c?.team
        ? {
            name: c.team.displayName ?? c.team.shortDisplayName ?? '',
            shortName: c.team.shortDisplayName ?? c.team.abbreviation ?? c.team.displayName ?? '',
            abbreviation: c.team.abbreviation,
            logo: c.team.logo,
            score: c.score,
            winner: c.winner,
          }
        : undefined;
    const rawState = comp?.status?.type?.state;
    const state: SportsFixture['state'] =
      rawState === 'in' ? 'live' : rawState === 'post' ? 'final' : 'scheduled';
    const broadcasts = (comp?.broadcasts ?? []).flatMap((b) => b.names ?? []);
    return {
      id: `${league.id}:${ev.id ?? ev.name ?? Math.random()}`,
      leagueId: league.id,
      leagueName: league.shortName,
      name: ev.name ?? league.name,
      startMs: ev.date ? Date.parse(ev.date) : Date.now(),
      state,
      statusText:
        comp?.status?.type?.shortDetail ??
        comp?.status?.type?.description ??
        (state === 'live' ? 'LIVE' : ''),
      home: toTeam(homeRaw),
      away: toTeam(awayRaw),
      broadcasts,
    };
  });
}

export function useSportsPreferences() {
  const [followed, setFollowed] = React.useState<string[]>(() => {
    const saved = storage.get<string[]>(FOLLOWS_KEY);
    return saved && saved.length > 0 ? saved : DEFAULT_FOLLOWS;
  });
  const [hideScores, setHideScores] = React.useState<boolean>(
    () => storage.get<boolean>(HIDE_SCORES_KEY) ?? false
  );

  const toggleLeague = React.useCallback((id: string) => {
    setFollowed((prev) => {
      const next = prev.includes(id)
        ? prev.filter((item) => item !== id)
        : [...prev, id];
      const safe = next.length > 0 ? next : prev;
      storage.set(FOLLOWS_KEY, safe);
      return safe;
    });
  }, []);

  const toggleHideScores = React.useCallback(() => {
    setHideScores((prev) => {
      const next = !prev;
      storage.set(HIDE_SCORES_KEY, next);
      return next;
    });
  }, []);

  return { followed, toggleLeague, hideScores, toggleHideScores };
}

export function useScoreboards(leagueIds: string[]) {
  const leagues = React.useMemo(
    () => SPORTS_LEAGUES.filter((l) => leagueIds.includes(l.id)),
    [leagueIds]
  );

  const results = useQueries({
    queries: leagues.map((league) => ({
      queryKey: ['onda-sports', league.id],
      queryFn: () => fetchLeagueFixtures(league),
      staleTime: 45_000,
      refetchInterval: 60_000,
      retry: 1,
    })),
  });

  const isLoading = results.some((r) => r.isLoading);
  const fixtures = React.useMemo(() => {
    const rank = (s: SportsFixture['state']) =>
      s === 'live' ? 0 : s === 'scheduled' ? 1 : 2;
    return results
      .flatMap((r) => r.data ?? [])
      .sort((a, b) => rank(a.state) - rank(b.state) || a.startMs - b.startMs);
  }, [results]);

  const refetchAll = React.useCallback(() => {
    results.forEach((r) => void r.refetch());
  }, [results]);

  return { fixtures, isLoading, refetchAll };
}

/** Matches a fixture's broadcasters or team names against Live TV channels. */
export function matchChannelForFixture(
  fixture: SportsFixture,
  channels: BaseItemDto[]
): BaseItemDto | undefined {
  if (!channels.length) return undefined;
  const needles = [
    ...fixture.broadcasts,
    fixture.home?.shortName ?? '',
    fixture.away?.shortName ?? '',
  ]
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 3);

  for (const needle of needles) {
    const found = channels.find((ch) => {
      const name = (ch.Name ?? '').toLowerCase();
      const prog = (ch.CurrentProgram?.Name ?? '').toLowerCase();
      return name.includes(needle) || prog.includes(needle);
    });
    if (found) return found;
  }
  return undefined;
}
