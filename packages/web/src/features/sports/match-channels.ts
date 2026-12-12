import type { SportsFixture } from './sports';
import {
  programmesOf,
  type Epg,
  type EpgProgramme,
  type IptvChannel,
} from '@/features/live-tv/iptv-store';

/** A channel that shows a fixture, and the programme it shows it in. */
export interface MatchChannel {
  channelId: string;
  /** The programme's start; none where only the channel's name matched. */
  startMs?: number;
  /** 3: both teams in the programme; 2: one team and the league; 1: the channel's name only. */
  strength: number;
}

export interface FixtureMatches {
  /** The channels showing each fixture, best first. */
  byFixture: Map<string, MatchChannel[]>;
  /** The fixture a programme shows, by `programmeKey`. */
  byProgramme: Map<string, SportsFixture>;
}

export const programmeKey = (channelId: string, startMs: number) =>
  `${channelId}|${startMs}`;

const HOUR = 3_600_000;
/** A programme counts when it starts this long before kickoff, or by this long after. */
const BEFORE_KICKOFF = 2 * HOUR;
const AFTER_KICKOFF = 45 * 60_000;
/** Fixtures worth looking for: live, kicked off this recently, or starting within this long. */
const STARTED_WITHIN = 5 * HOUR;
const STARTING_WITHIN = 36 * HOUR;
/** Channels matched on their name alone, where no programme names the game. */
const NAME_ONLY_MAX = 3;

/** Words that a team's name carries in one place and not another. */
const FILLER = new Set(['fc', 'afc', 'cf', 'sc', 'ac', 'the', 'club', 'de', 'cd', 'sv']);

export function normalise(text: string): string {
  return ` ${text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((word) => word && !FILLER.has(word))
    .join(' ')} `;
}

/** The ways a guide writes a team: its full name and short name, of at least four letters. */
function teamNeedles(team: SportsFixture['home']): string[] {
  if (!team) return [];
  const names = [team.name, team.shortName]
    .map((name) => normalise(name ?? '').trim())
    .filter((name) => name.length >= 4);
  return [...new Set(names)];
}

const mentions = (text: string, needles: string[]) =>
  needles.some((needle) => text.includes(` ${needle} `));

interface Candidate {
  channel: IptvChannel;
  programme: EpgProgramme;
  text: string;
}

/**
 * Finds the IPTV channels that show each fixture, from the guide's
 * programmes around its kickoff and, where none names it, the channel's name
 * against the fixture's broadcasters.
 */
export function matchFixtures(
  fixtures: SportsFixture[],
  channels: IptvChannel[],
  epg: Epg,
  now = Date.now()
): FixtureMatches {
  const byFixture = new Map<string, MatchChannel[]>();
  const byProgramme = new Map<string, SportsFixture>();
  const wanted = fixtures.filter(
    (f) =>
      f.state === 'live' ||
      (f.startMs > now - STARTED_WITHIN && f.startMs < now + STARTING_WITHIN)
  );
  if (!wanted.length || !channels.length) return { byFixture, byProgramme };

  // Every programme around the fixtures' kickoffs, its text normalised once.
  const from = Math.min(...wanted.map((f) => f.startMs)) - BEFORE_KICKOFF;
  const to = Math.max(...wanted.map((f) => f.startMs)) + AFTER_KICKOFF;
  const candidates: Candidate[] = [];
  for (const channel of channels) {
    for (const programme of programmesOf(epg, channel)) {
      if (programme.endMs <= from) continue;
      if (programme.startMs > to) break;
      candidates.push({
        channel,
        programme,
        text: normalise(
          `${programme.title} ${programme.sub ?? ''} ${programme.desc ?? ''}`
        ),
      });
    }
  }
  candidates.sort((a, b) => a.programme.startMs - b.programme.startMs);

  for (const fixture of wanted) {
    const home = teamNeedles(fixture.home);
    const away = teamNeedles(fixture.away);
    if (!home.length && !away.length) continue;
    const league = normalise(fixture.leagueName).trim();
    const found = new Map<string, MatchChannel>();
    for (const { channel, programme, text } of candidates) {
      if (programme.startMs > fixture.startMs + AFTER_KICKOFF) break;
      if (
        programme.startMs < fixture.startMs - BEFORE_KICKOFF ||
        programme.endMs <= fixture.startMs
      )
        continue;
      const both = mentions(text, home) && mentions(text, away);
      const one = mentions(text, home) || mentions(text, away);
      const strength = both ? 3 : one && league.length >= 2 && text.includes(` ${league} `) ? 2 : 0;
      if (!strength) continue;
      const was = found.get(channel.id);
      if (was && was.strength >= strength) continue;
      found.set(channel.id, {
        channelId: channel.id,
        startMs: programme.startMs,
        strength,
      });
      byProgramme.set(programmeKey(channel.id, programme.startMs), fixture);
    }
    if (!found.size && fixture.broadcasts.length) {
      const names = fixture.broadcasts
        .map((b) => normalise(b).trim())
        .filter((b) => b.length >= 3);
      for (const channel of channels) {
        if (found.size >= NAME_ONLY_MAX) break;
        const name = normalise(channel.name);
        if (names.some((b) => name.includes(` ${b} `)))
          found.set(channel.id, { channelId: channel.id, strength: 1 });
      }
    }
    if (found.size)
      byFixture.set(
        fixture.id,
        [...found.values()].sort((a, b) => b.strength - a.strength)
      );
  }
  return { byFixture, byProgramme };
}
