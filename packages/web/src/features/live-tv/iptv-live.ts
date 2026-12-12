import { t } from '@lingui/core/macro';
import React from 'react';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useSession } from '@/lib/jellyfin/session';
import { canPreview, playLinkDocked } from '@/lib/playback/session';
import { navigate, to } from '@/lib/paths';
import {
  matchFixtures,
  programmeKey,
  type FixtureMatches,
} from '@/features/sports/match-channels';
import type { SportsFixture } from '@/features/sports/sports';
import {
  logoSrc,
  programmesOf,
  useIptvStore,
  type Epg,
  type IptvChannel,
} from './iptv-store';
import { ALL, FAVOURITES, RECENT, recentChannels, type ChannelGroup } from './live-tv';

/** The group of channels showing the fixtures followed, live and coming up. */
export const MATCHES = 'matches';

/** What an IPTV channel or programme carries beyond Jellyfin's fields. */
export interface IptvExtras {
  aiostreams?: {
    /** The channel's own logo, which no server image stands in for. */
    logo?: string;
    /** The channel's stream. */
    url?: string;
    /** The fixture a programme shows. */
    match?: SportsFixture;
  };
}

export const extrasOf = (item: BaseItemDto | undefined) =>
  (item as IptvExtras | undefined)?.aiostreams;

export const isIptvItem = (item: BaseItemDto | undefined) => !!extrasOf(item)?.url;

const iso = (ms: number) => new Date(ms).toISOString();

/** A channel as the guide draws one. */
function channelItem(ch: IptvChannel, number: number, favourite: boolean): BaseItemDto {
  return {
    Id: ch.id,
    Name: ch.name,
    Type: 'TvChannel',
    ChannelNumber: String(number),
    UserData: { IsFavorite: favourite, Key: ch.id },
    aiostreams: { logo: logoSrc(ch.logo), url: ch.url },
  } as BaseItemDto;
}

function programmeItems(
  ch: IptvChannel,
  epg: Epg,
  from: number,
  to: number,
  matches: FixtureMatches
): BaseItemDto[] {
  const out: BaseItemDto[] = [];
  for (const p of programmesOf(epg, ch)) {
    if (p.endMs <= from) continue;
    if (p.startMs >= to) break;
    const match = matches.byProgramme.get(programmeKey(ch.id, p.startMs));
    out.push({
      Id: `${ch.id}|${p.startMs}`,
      Name: p.title,
      EpisodeTitle: p.sub,
      Overview: p.desc,
      Type: 'Program',
      StartDate: iso(p.startMs),
      EndDate: iso(p.endMs),
      ChannelId: ch.id,
      ChannelName: ch.name,
      ...(match && { aiostreams: { match } }),
    } as BaseItemDto);
  }
  return out;
}

/**
 * Programmes by channel id, made for a channel the first time a row asks:
 * a category can hold thousands of channels and only some are drawn.
 */
class Schedules extends Map<string, BaseItemDto[]> {
  constructor(private make: (id: string) => BaseItemDto[] | undefined) {
    super();
  }
  override get(id: string): BaseItemDto[] | undefined {
    if (!super.has(id)) {
      const made = this.make(id);
      if (!made) return undefined;
      super.set(id, made);
    }
    return super.get(id);
  }
}

/**
 * The IPTV playlists as Live TV's groups, channels and programmes, in the
 * shapes the guide draws a server's in, with fixtures matched to them.
 */
export function useIptvLive(fixtures: SportsFixture[]) {
  const store = useIptvStore();
  const { user } = useSession();
  const { channels, epg, favs } = store;

  // Each channel's number: the playlist's own where it gives one, else its place.
  const items = React.useMemo(() => {
    const favourite = new Set(favs);
    const map = new Map<string, BaseItemDto>();
    channels.forEach((ch, i) =>
      map.set(ch.id, channelItem(ch, ch.number ?? i + 1, favourite.has(ch.id)))
    );
    return map;
  }, [channels, favs]);
  const byId = React.useMemo(
    () => new Map(channels.map((ch) => [ch.id, ch] as const)),
    [channels]
  );

  // Matched again as scores come in, every minute or so.
  const matches = React.useMemo(
    () => matchFixtures(fixtures, channels, epg),
    [fixtures, channels, epg]
  );

  // Read each draw; kept as one array while it says the same.
  const recentKey = recentChannels(user.Id!).join(',');
  const recent = React.useMemo(() => (recentKey ? recentKey.split(',') : []), [recentKey]);
  const matchChannels = React.useMemo(() => {
    const rank = (f: SportsFixture) => (f.state === 'live' ? 0 : f.state === 'scheduled' ? 1 : 2);
    const ids: string[] = [];
    [...fixtures]
      .sort((a, b) => rank(a) - rank(b) || a.startMs - b.startMs)
      .forEach((f) =>
        matches.byFixture.get(f.id)?.forEach((m) => {
          if (!ids.includes(m.channelId)) ids.push(m.channelId);
        })
      );
    return ids;
  }, [fixtures, matches]);

  const groups = React.useMemo((): ChannelGroup[] => {
    const seen = new Set<string>();
    const named: ChannelGroup[] = [];
    for (const ch of channels)
      if (!seen.has(ch.group)) {
        seen.add(ch.group);
        named.push({ id: `group:${ch.group}`, name: ch.group });
      }
    return [
      ...(matchChannels.length ? [{ id: MATCHES, name: t`Matches` }] : []),
      ...(favs.length ? [{ id: FAVOURITES, name: t`Favourites` }] : []),
      ...(recent.some((id) => items.has(id)) ? [{ id: RECENT, name: t`Recent` }] : []),
      { id: ALL, name: t`All channels` },
      ...named,
    ];
  }, [channels, favs, recent, items, matchChannels]);

  const channelsOf = React.useCallback(
    (group: string): BaseItemDto[] => {
      const pick = (ids: string[]) =>
        ids.map((id) => items.get(id)).filter((c): c is BaseItemDto => !!c);
      if (group === MATCHES) return pick(matchChannels);
      if (group === FAVOURITES) return pick(favs);
      if (group === RECENT) return pick(recent);
      if (group.startsWith('group:')) {
        const name = group.slice('group:'.length);
        return pick(channels.filter((ch) => ch.group === name).map((ch) => ch.id));
      }
      return [...items.values()];
    },
    [items, channels, favs, recent, matchChannels]
  );

  /** Programmes overlapping `from`..`to`, epoch millis, by channel id. */
  const schedulesFor = React.useCallback(
    (from: number, to: number): Map<string, BaseItemDto[]> =>
      new Schedules((id) => {
        const ch = byId.get(id);
        return ch ? programmeItems(ch, epg, from, to, matches) : undefined;
      }),
    [byId, epg, matches]
  );

  /** The guide's first and last programme, for the days it offers. */
  const range = React.useMemo(() => {
    let from = Infinity;
    let to = -Infinity;
    for (const list of Object.values(epg)) {
      if (!list.length) continue;
      from = Math.min(from, list[0].startMs);
      to = Math.max(to, list[list.length - 1].endMs);
    }
    return Number.isFinite(from) ? { from, to } : undefined;
  }, [epg]);

  /** The channels other than `channelId` that show the same fixture. */
  const alsoOn = React.useCallback(
    (fixture: SportsFixture, channelId?: string): BaseItemDto[] =>
      (matches.byFixture.get(fixture.id) ?? [])
        .filter((m) => m.channelId !== channelId)
        .map((m) => items.get(m.channelId))
        .filter((c): c is BaseItemDto => !!c),
    [matches, items]
  );

  return {
    store,
    groups,
    channelsOf,
    schedulesFor,
    range,
    alsoOn,
    channelById: (id: string) => byId.get(id),
    hasGuide: Object.keys(epg).length > 0,
  };
}

/**
 * Plays an IPTV channel as live: in the page's preview where it has one and
 * `docked` asks for it, else full screen.
 */
export function playIptv(url: string, name: string, docked = false): void {
  if (docked && canPreview()) playLinkDocked({ link: url, name, live: true });
  else navigate(to.link(url, { name, live: true }));
}
