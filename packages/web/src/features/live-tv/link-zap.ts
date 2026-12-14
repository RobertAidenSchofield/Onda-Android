import { rememberChannel } from '@/features/live-tv/live-tv';
import { zapToLink } from '@/lib/playback/session';
import { multiViewLineup } from './multi-view';

/** Changing channel from an IPTV channel's player, through the guide's group it was opened from. */
export interface LinkZap {
  /** Missing where the channel isn't in that group, or the group has no other. */
  step?: (sign: number) => void;
  /** False when no channel in the group has that number. */
  toNumber(number: string): boolean;
}

/** Undefined for a link that isn't a live channel. */
export function linkZap(url: string, live: boolean | undefined): LinkZap | undefined {
  if (!live) return undefined;
  const lineup = multiViewLineup();
  const at = lineup.findIndex((c) => c.url === url);
  const play = (channel: (typeof lineup)[number]) => {
    if (channel.url === url) return;
    rememberChannel(channel.id);
    zapToLink({ link: channel.url, name: channel.name, live: true });
  };
  return {
    step:
      at >= 0 && lineup.length > 1
        ? (sign) => play(lineup[(at + sign + lineup.length) % lineup.length])
        : undefined,
    toNumber: (number) => {
      const found = lineup.find((c) => c.number === number);
      if (found) play(found);
      return !!found;
    },
  };
}
