import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiBell, BiMenu } from 'react-icons/bi';
import { Drawer } from '@aiostreams/ui/drawer';
import { cn } from '@aiostreams/ui/core/styling';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { airTime, duration } from '@/lib/format';
import { currentHost } from '@/lib/hosts';
import {
  airedShare,
  channelArt,
  endOf,
  startOf,
} from '@/features/live-tv/live-tv';
import { CachedImage } from '@/components/cached-image';
import { useAction } from '@/lib/input';

const range = (p: BaseItemDto) =>
  [p.StartDate && airTime(p.StartDate), p.EndDate && airTime(p.EndDate)]
    .filter(Boolean)
    .join(' – ');

/**
 * What the guide's keys are on, in full, beside the preview: the channel, the
 * programme with its time left, what follows, and the match it shows.
 */
export function NowPanel({
  channel,
  programme,
  next,
  now,
  playing,
  reminded,
  noGuide,
  children,
  className,
}: {
  channel?: BaseItemDto;
  programme?: BaseItemDto;
  next?: BaseItemDto;
  now: number;
  /** The channel in the preview, where OK again opens it full screen. */
  playing: boolean;
  reminded: boolean;
  /** Why there is no guide, where the channel has none. */
  noGuide?: string;
  /** Drawn under the programme: the match it shows. */
  children?: React.ReactNode;
  className?: string;
}) {
  const { client } = useSession();
  const logo = channel && channelArt(client, channel, { maxWidth: 96 });
  const airing = !!programme && startOf(programme) <= now && now < endOf(programme);
  const left = programme && airing ? duration(endOf(programme) - now) : '';
  return (
    <section
      data-ui="now-panel"
      className={cn(
        'flex min-h-0 min-w-0 flex-col gap-1.5 overflow-hidden rounded-2xl bg-white/[0.06] px-5 py-4 ring-1 ring-white/10 backdrop-blur',
        className
      )}
    >
      {channel && (
        <div className="flex min-w-0 items-center gap-2.5">
          {logo && (
            <CachedImage src={logo} alt="" className="h-6 w-10 flex-none object-contain" />
          )}
          {channel.ChannelNumber && (
            <span className="text-sm font-semibold tabular-nums text-[rgb(var(--color-brand-300))]">
              {channel.ChannelNumber}
            </span>
          )}
          <span className="truncate text-sm font-medium text-gray-300">{channel.Name}</span>
          {playing && (
            <span className="flex-none text-xs font-medium text-[rgb(var(--color-brand-300))]">
              {currentHost().tv ? (
                <Trans>OK again for full screen</Trans>
              ) : (
                <Trans>Tap again for full screen</Trans>
              )}
            </span>
          )}
        </div>
      )}
      <h2 data-name="programme" className="truncate text-xl font-bold">
        {programme?.Name ?? (channel ? t`No guide information` : '')}
      </h2>
      {!programme && channel && noGuide && (
        <p data-name="no-guide" className="line-clamp-2 text-sm text-[--muted]">
          {noGuide}
        </p>
      )}
      {programme && (
        <div className="flex items-center gap-3 text-sm tabular-nums text-gray-300">
          <span>
            {range(programme)}
            {left && ` · ${t`${left} left`}`}
          </span>
          {airing && (
            <span className="h-1 w-40 overflow-hidden rounded-full bg-white/10">
              <span
                className="block h-full bg-[rgb(var(--color-brand-400))]"
                style={{ width: `${airedShare(programme, now) * 100}%` }}
              />
            </span>
          )}
          {reminded && <BiBell aria-label={t`Reminder set`} className="text-base" />}
        </div>
      )}
      {children ??
        (programme?.Overview && (
          <p className="line-clamp-2 text-sm text-gray-300/80">{programme.Overview}</p>
        ))}
      {next && (
        <p className="truncate text-xs text-[--muted]">
          <Trans>Next</Trans>
          {`  ${next.StartDate ? airTime(next.StartDate) : ''}  ${next.Name ?? ''}`}
        </p>
      )}
    </section>
  );
}

/** The group shown, above the channels; OK opens the others. */
export function GroupButton({
  name,
  onOpen,
  onDown,
}: {
  name: string;
  onOpen(): void;
  /** Down, back into the guide. */
  onDown(): void;
}) {
  // It sits in the guide's grid, whose keys the app leaves to the page.
  return (
    <button
      type="button"
      data-ui="live-group-button"
      className="mx-1 flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full bg-white/[0.08] px-3 text-sm font-semibold text-white outline-none hover:bg-white/[0.14] focus-visible:bg-white focus-visible:text-black"
      onClick={onOpen}
      onKeyDown={(e) => {
        const run = { ArrowDown: onDown, ArrowLeft: onOpen }[e.key];
        if (!run) return;
        e.preventDefault();
        e.stopPropagation();
        run();
      }}
    >
      <BiMenu className="flex-none text-base" />
      <span className="truncate">{name}</span>
    </button>
  );
}

export interface GuideGroup {
  id: string;
  name: string;
  count: number;
}

/**
 * The groups, over the guide's left edge, as an IPTV player keeps them; the
 * guide keeps the whole width the rest of the time. Back or Right closes it
 * without changing group.
 */
export function GroupDrawer({
  open,
  groups,
  selected,
  actions,
  onSelect,
  onClose,
}: {
  open: boolean;
  groups: GuideGroup[];
  selected: string;
  /** The buttons above the groups: the list view, the playlists, the day. */
  actions: React.ReactNode;
  onSelect(id: string): void;
  onClose(): void;
}) {
  const list = React.useRef<HTMLDivElement>(null);
  // Right closes it, as nothing lies right of the groups.
  useAction(
    'nav.right',
    () => {
      const dialog = list.current?.closest('[role=dialog]');
      if (!dialog?.contains(document.activeElement)) return false;
      onClose();
    },
    open
  );
  return (
    <Drawer
      data-ui="live-drawer"
      open={open}
      onOpenChange={(next) => !next && onClose()}
      side="left"
      size="sm"
      title={t`Groups`}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        list.current?.querySelector<HTMLElement>('[aria-current=true]')?.focus();
      }}
    >
      <div className="flex h-full min-h-0 flex-col gap-4">
        <div data-ui="live-drawer-actions" className="flex flex-wrap items-center gap-2">
          {actions}
        </div>
        <div
          ref={list}
          role="list"
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1 pb-4"
        >
          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              role="listitem"
              data-ui="live-group"
              aria-current={g.id === selected}
              className={cn(
                'flex min-h-11 items-center gap-3 rounded-xl px-4 text-start text-base outline-none',
                g.id === selected ? 'bg-white/[0.14] font-semibold' : 'text-gray-300',
                'hover:bg-white/[0.1] focus-visible:bg-white focus-visible:text-black'
              )}
              onClick={() => onSelect(g.id)}
            >
              <span className="min-w-0 flex-1 truncate">{g.name}</span>
              <span className="flex-none text-sm tabular-nums opacity-60">{g.count}</span>
            </button>
          ))}
        </div>
      </div>
    </Drawer>
  );
}
