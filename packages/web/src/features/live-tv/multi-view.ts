import { appBridge } from '@/lib/hosts/shell/bridge';
import { closePlayback } from '@/lib/playback/session';

/** A channel as Multi-View plays it. */
export interface MultiViewChannel {
  name: string;
  number: string | null;
  url: string;
  /** The guide's id for it, which the recent channels keep. */
  id?: string;
}

/**
 * The channels Multi-View picks from: the group the guide last showed, which
 * the player, opened from it, offers too.
 */
let lineup: MultiViewChannel[] = [];

export const setMultiViewLineup = (channels: MultiViewChannel[]) => {
  lineup = channels;
};

/** The guide's group as last shown, which the player changes channel through. */
export const multiViewLineup = (): readonly MultiViewChannel[] => lineup;

/** Multi-View is the Android app's own screen; elsewhere there is none. */
export const hasMultiView = () => appBridge()?.platform === 'android';

/**
 * Opens Multi-View on the lineup, `playing` (else the first channel) in the
 * first view, once `close` has stopped what plays: the player's own way out
 * from its page, else the preview's. False where there is nothing to show.
 */
export function openMultiView({
  playing,
  channels = lineup,
  close = closePlayback,
}: {
  playing?: { url: string; name?: string };
  channels?: MultiViewChannel[];
  close?: () => void;
} = {}): boolean {
  const bridge = appBridge();
  if (bridge?.platform !== 'android' || (!channels.length && !playing)) return false;
  let first = playing ? channels.findIndex((c) => c.url === playing.url) : 0;
  // A channel played from elsewhere joins the lineup, in the first view.
  const list =
    first < 0 && playing
      ? [{ name: playing.name ?? '', number: null, url: playing.url }, ...channels]
      : channels;
  if (first < 0) first = 0;
  close();
  const sent = list.map(({ name, number, url }) => ({ name, number, url }));
  bridge.send({ type: 'multiview', channels: sent, slots: [first, -1, -1, -1] } as never);
  return true;
}
