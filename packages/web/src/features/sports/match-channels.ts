import type { FixtureTeam, SportsFixture } from './sports';
import { TEAM_ALIASES } from './team-aliases';
import {
  programmesOf,
  type Epg,
  type EpgProgramme,
  type IptvChannel,
} from '@/features/live-tv/iptv-store';

/**
 * Ties fixtures to the IPTV channels carrying them, as the Apple app's
 * `SportsMatcher` and `SportsChannelResolver` do: a programme counts only when
 * it names both teams and airs at kickoff, and channels rank by how plainly
 * they name the game.
 */

/** Why a channel was offered, strongest first; the Apple app's `ResolvedChannelSource`. */
export type MatchTier =
  /** Both teams in the title, or both in the sub-title: the fixture line itself. */
  | 'headline'
  /** Both teams named, split across the title and the sub-title. */
  | 'split'
  /** Both teams only in the description: a conference listing its games. */
  | 'description'
  /** No programme names the game; the channel's own name names both teams. */
  | 'channelName';

const TIER_RANK: Record<MatchTier, number> = {
  headline: 1,
  split: 2,
  description: 3,
  channelName: 4,
};

/** A channel that carries a fixture, and the programme it carries it in. */
export interface MatchChannel {
  channelId: string;
  tier: MatchTier;
  score: number;
  /** The programme's title and start; none where only the channel's name matched. */
  title?: string;
  startMs?: number;
  /** The single channel at the strongest tier: the one Watch tunes without asking. */
  confident: boolean;
}

export interface FixtureMatches {
  /** The channels carrying each fixture, best first, by fixture id. */
  byFixture: Map<string, MatchChannel[]>;
  /** The fixture id a programme shows, by `programmeKey`. */
  byProgramme: Map<string, string>;
}

export const programmeKey = (channelId: string, startMs: number) =>
  `${channelId}|${startMs}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A broadcast may start this long before kickoff (the build-up) or this long after. */
const LEAD_TIME = 2 * HOUR;
const LATE_START = 30 * MINUTE;
/** A programme on air at kickoff carries it, though it began up to this long before. */
const LONG_BLOCK = 8 * HOUR;
/** Fixtures resolved: live, or kicking off from this long ago to this far ahead. */
const LOOK_BACK = 6 * HOUR;
const LOOK_AHEAD = 7 * 24 * HOUR;
/** Only a description's head is searched: sports bodies front-load the fixture. */
const DESCRIPTION_SCAN = 200;

const SUBTITLE_WEIGHT = 3;
const TITLE_WEIGHT = 2;
const DESCRIPTION_WEIGHT = 1;
const BROADCASTER_BONUS = 1;
const NAME_MATCH_SCORE = 1;

/** Generic club affixes that don't tell one team from another. */
const STOPWORDS = new Set(['afc', 'ssc', 'club', 'calcio', 'football', 'fussball']);

/** Lowercased, accents folded, punctuation as spaces, padded for whole-word search. */
export function normalise(text: string): string {
  const words = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return ` ${words} `;
}

/** A name's distinctive words: three letters or more, generic affixes dropped. */
export function tokensForName(name: string): Set<string> {
  const raw = normalise(name)
    .trim()
    .split(' ')
    .filter((word) => word.length >= 3);
  const meaningful = raw.filter((word) => !STOPWORDS.has(word));
  return new Set(meaningful.length ? meaningful : raw);
}

const foldKey = (text: string) => normalise(text).trim();
const ALIASES = new Map(
  Object.entries(TEAM_ALIASES).map(([key, values]) => [foldKey(key), values])
);

/** A team's tokens: its names, its abbreviation of three letters or more, and its aliases. */
export function teamTokens(team: FixtureTeam): Set<string> {
  const names = [team.name, team.shortName];
  if (team.abbreviation && team.abbreviation.length >= 3) names.push(team.abbreviation);
  for (const name of [team.name, team.shortName])
    names.push(...(ALIASES.get(foldKey(name)) ?? []));
  const tokens = new Set<string>();
  for (const name of names) for (const token of tokensForName(name)) tokens.add(token);
  return tokens;
}

const present = (tokens: Set<string>, haystack: string) => {
  for (const token of tokens) if (haystack.includes(` ${token} `)) return true;
  return false;
};

/** Whether a programme can be the broadcast of a game kicking off at `kickoff`. */
export function carries(startMs: number, endMs: number, kickoff: number): boolean {
  if (startMs >= kickoff - LEAD_TIME && startMs <= kickoff + LATE_START) return true;
  return startMs <= kickoff && endMs > kickoff;
}

interface Candidate {
  programme: EpgProgramme;
  title: string;
  subtitle: string;
  description: string;
}

interface Hit {
  score: number;
  inOneField: boolean;
  descriptionOnly: boolean;
  programme: EpgProgramme;
}

const better = (a: Hit, b: Hit | undefined, kickoff: number) => {
  if (!b) return true;
  if (a.descriptionOnly !== b.descriptionOnly) return !a.descriptionOnly;
  if (a.inOneField !== b.inOneField) return a.inOneField;
  if (a.score !== b.score) return a.score > b.score;
  return (
    Math.abs(a.programme.startMs - kickoff) < Math.abs(b.programme.startMs - kickoff)
  );
};

/** The programme on one channel that best names the game, or none. */
function bestHit(
  candidates: Candidate[],
  home: Set<string>,
  away: Set<string>,
  kickoff: number
): Hit | undefined {
  let best: Hit | undefined;
  for (const c of candidates) {
    if (!carries(c.programme.startMs, c.programme.endMs, kickoff)) continue;
    const homeInTitle = present(home, c.title);
    const homeInSub = present(home, c.subtitle);
    const awayInTitle = present(away, c.title);
    const awayInSub = present(away, c.subtitle);
    const homeInHeadline = homeInTitle || homeInSub;
    const awayInHeadline = awayInTitle || awayInSub;
    if (!(homeInHeadline || present(home, c.description))) continue;
    if (!(awayInHeadline || present(away, c.description))) continue;
    const descriptionOnly = !(homeInHeadline && awayInHeadline);
    const hit: Hit = {
      inOneField: (homeInTitle && awayInTitle) || (homeInSub && awayInSub),
      descriptionOnly,
      score:
        (homeInSub ? SUBTITLE_WEIGHT : 0) +
        (awayInSub ? SUBTITLE_WEIGHT : 0) +
        (homeInTitle ? TITLE_WEIGHT : 0) +
        (awayInTitle ? TITLE_WEIGHT : 0) +
        (descriptionOnly ? DESCRIPTION_WEIGHT : 0),
      programme: c.programme,
    };
    if (better(hit, best, kickoff)) best = hit;
  }
  return best;
}

/** Orders by tier, then score, then nearness to kickoff; the leader is confident alone at its tier. */
function ranked(channels: MatchChannel[], kickoff: number): MatchChannel[] {
  const gap = (c: MatchChannel) =>
    c.startMs === undefined ? Infinity : Math.abs(c.startMs - kickoff);
  const sorted = [...channels].sort(
    (a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] || b.score - a.score || gap(a) - gap(b)
  );
  if (sorted.length) {
    const top = TIER_RANK[sorted[0].tier];
    if (sorted.filter((c) => TIER_RANK[c.tier] === top).length === 1)
      sorted[0] = { ...sorted[0], confident: true };
  }
  return sorted;
}

/** Fixtures worth resolving: two sides, not called off, live or around now to a week ahead. */
export const resolvable = (f: SportsFixture, now: number) =>
  f.state !== 'postponed' &&
  !!f.home &&
  !!f.away &&
  (f.state === 'live' || (f.startMs >= now - LOOK_BACK && f.startMs <= now + LOOK_AHEAD));

/**
 * Finds the IPTV channels carrying each fixture from the guide's programmes
 * around its kickoff, and, where no programme names it, from the channel's own
 * name. A guide holds hundreds of thousands of programmes, so only those
 * starting in some fixture's window are folded, each once.
 */
export function matchFixtures(
  fixtures: SportsFixture[],
  channels: IptvChannel[],
  epg: Epg,
  now = Date.now()
): FixtureMatches {
  const byFixture = new Map<string, MatchChannel[]>();
  const byProgramme = new Map<string, string>();
  const wanted = fixtures.filter((f) => resolvable(f, now));
  if (!wanted.length || !channels.length) return { byFixture, byProgramme };

  // Every hour some fixture's window covers, by programme start.
  const hours = new Set<number>();
  for (const f of wanted)
    for (let at = f.startMs - LONG_BLOCK; at <= f.startMs + LATE_START; at += HOUR)
      hours.add(Math.floor(at / HOUR));

  const candidates = new Map<string, Candidate[]>();
  const names = new Map<string, string>();
  for (const ch of channels) {
    names.set(ch.id, normalise(ch.name));
    const list: Candidate[] = [];
    for (const p of programmesOf(epg, ch)) {
      if (!hours.has(Math.floor(p.startMs / HOUR))) continue;
      list.push({
        programme: p,
        title: normalise(p.title),
        subtitle: normalise(p.sub ?? ''),
        description: normalise((p.desc ?? '').slice(0, DESCRIPTION_SCAN)),
      });
    }
    if (list.length) candidates.set(ch.id, list);
  }

  for (const fixture of wanted) {
    const home = teamTokens(fixture.home!);
    const away = teamTokens(fixture.away!);
    if (!home.size || !away.size) continue;
    // Several channels list the same game; the one on the network ESPN names leads its tier.
    const broadcasters = fixture.broadcasts
      .map(tokensForName)
      .filter((tokens) => tokens.size > 0);
    const onBroadcaster = (name: string) =>
      broadcasters.some((tokens) =>
        [...tokens].every((token) => name.includes(` ${token} `))
      );
    const found: MatchChannel[] = [];
    for (const ch of channels) {
      const name = names.get(ch.id)!;
      const list = candidates.get(ch.id);
      const hit = list && bestHit(list, home, away, fixture.startMs);
      if (hit) {
        found.push({
          channelId: ch.id,
          tier: hit.descriptionOnly ? 'description' : hit.inOneField ? 'headline' : 'split',
          score: hit.score + (onBroadcaster(name) ? BROADCASTER_BONUS : 0),
          title: hit.programme.title,
          startMs: hit.programme.startMs,
          confident: false,
        });
        byProgramme.set(programmeKey(ch.id, hit.programme.startMs), fixture.id);
      } else if (present(home, name) && present(away, name)) {
        found.push({
          channelId: ch.id,
          tier: 'channelName',
          score: NAME_MATCH_SCORE,
          confident: false,
        });
      }
    }
    if (found.length) byFixture.set(fixture.id, ranked(found, fixture.startMs));
  }
  return { byFixture, byProgramme };
}

/** What the match depends on: which games, and when; not their scores. */
export const fixturesKey = (fixtures: SportsFixture[]) =>
  fixtures.map((f) => `${f.id}@${f.startMs}:${f.state === 'postponed' ? 0 : 1}`).join('|');
