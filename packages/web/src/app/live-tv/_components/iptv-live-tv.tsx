import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import {
  BiCog,
  BiGridAlt,
  BiHeart,
  BiHistory,
  BiListUl,
  BiRefresh,
  BiServer,
  BiTrophy,
  BiWindows,
} from 'react-icons/bi';
import { toast } from 'sonner';
import { Button } from '@aiostreams/ui/button';
import { cn } from '@aiostreams/ui/core/styling';
import { useMediaQuery } from '@aiostreams/ui/hooks/media-query';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { airTime } from '@/lib/format';
import { storage } from '@/lib/storage';
import { useLatest } from '@/hooks/use-latest';
import { expandPlayback, usePlayback } from '@/lib/playback/session';
import { focusOn, isTextField, useAction } from '@/lib/input';
import {
  ALL,
  FAVOURITES,
  RECENT,
  airingAt,
  endOf,
  lastChannelId,
  lastGroup,
  matchOf,
  noteChannelPlayed,
  rememberChannel,
  rememberGroup,
  startOf,
  useNow,
  useReminders,
} from '@/features/live-tv/live-tv';
import { ChannelList } from '@/features/live-tv/channel-list';
import { NumberEntry, useNumberEntry } from '@/features/live-tv/channel-number';
import { MATCHES, extrasOf, playIptv, useIptvLive } from '@/features/live-tv/iptv-live';
import { fillShortEpg, refreshIptvIfStale, refreshPlaylists } from '@/features/live-tv/iptv-store';
import {
  hasMultiView,
  openMultiView,
  setMultiViewLineup,
} from '@/features/live-tv/multi-view';
import { useScoreboards, useSportsPreferences } from '@/features/sports/sports';
import { MatchBoard } from '@/features/sports/match-badge';
import { ChannelDetails, Preview } from './channel-details';
import { GUIDE_SPAN, Guide, programmeAt } from './guide';
import { DayPicker, dayName, dayOffsets, midnight } from './day-picker';
import {
  GroupButton,
  GroupDrawer,
  GroupRail,
  NowPanel,
  RailAction,
  type RailEntry,
} from './iptv-guide-parts';
import { PAGE, WIDE } from './page-frame';

const HOUR_MS = 3_600_000;
/** Moving through the guide waits this long before the details follow. */
const DETAILS_DELAY_MS = 150;
/** Side by side above the guide from this width; a phone stacks them. */
const SIDE_BY_SIDE = '(min-width: 768px)';
const VIEW_KEY = 'onda-iptv-view';
const noRange = () => {};
/** The groups the rail keeps first, each with its icon. */
const PINNED: Record<string, React.ReactNode> = {
  [MATCHES]: <BiTrophy />,
  [FAVOURITES]: <BiHeart />,
  [RECENT]: <BiHistory />,
  [ALL]: <BiGridAlt />,
};

/** Multi-View's place on the rail, among the groups. */
const MULTI_VIEW = 'multiview';

type View = 'guide' | 'list';

/**
 * Live TV from the IPTV playlists, laid out as a dedicated IPTV player and the
 * Apple TV app lay it out: the channel playing in a preview at the top left,
 * what the keys are on in full beside it, and the guide filling the rest. The
 * groups open as a drawer from the left (Left at the guide's start, or OK on
 * the group above the channels), so the guide keeps the whole width.
 *
 * OK on a channel plays it in the preview; OK again opens it full screen.
 * Programmes showing a game followed in Match Scores carry its score, and the
 * panel lists the other channels showing it.
 */
export function IptvLiveTv({
  onManage,
  onServer,
}: {
  /** Opens the playlists, to add or remove one. */
  onManage(): void;
  /** Back to the server's own Live TV, where it has one. */
  onServer?: () => void;
}) {
  const { user } = useSession();
  const sports = useSportsPreferences();
  const { fixtures } = useScoreboards(sports.followed);
  const live = useIptvLive(fixtures);
  const { store, groups } = live;
  const now = useNow();
  const sideBySide = useMediaQuery(SIDE_BY_SIDE);
  // The groups stay down the side where there is room, as on the Apple TV app.
  const railed = useMediaQuery(WIDE);
  React.useEffect(() => void refreshIptvIfStale(), []);

  const [requested, setRequested] = React.useState(lastGroup);
  const group = groups.some((g) => g.id === requested)
    ? requested
    : (groups.find((g) => g.id === MATCHES) ?? groups.find((g) => g.id === ALL))!.id;
  const [drawer, setDrawer] = React.useState(false);
  const chooseGroup = (next: string) => {
    rememberGroup(next);
    setRequested(next);
    setPlacedFor(null);
    setDrawer(false);
  };
  const { channelsOf } = live;
  const channels = React.useMemo(() => channelsOf(group), [channelsOf, group]);
  const groupSizes = React.useMemo(
    () => groups.map((g) => ({ ...g, count: live.groupSizes.get(g.id) ?? 0 })),
    [groups, live.groupSizes]
  );
  const groupName = groups.find((g) => g.id === group)?.name ?? '';

  // The guide is what opens, as on an IPTV player; the list only when chosen.
  const [view, setView] = React.useState<View>(
    () => (storage.get<View>(VIEW_KEY) === 'list' ? 'list' : 'guide')
  );
  const chooseView = (next: View) => {
    storage.set(VIEW_KEY, next);
    setView(next);
    setDrawer(false);
  };
  const guide = view === 'guide';

  // What plays in the preview, which a channel row marks.
  const playing = usePlayback();
  const dockedLink = playing?.mini && 'link' in playing ? playing.link : undefined;
  const playingId = dockedLink
    ? channels.find((c) => extrasOf(c)?.url === dockedLink)?.Id
    : undefined;
  const docked = !!dockedLink;

  const reminders = useReminders();
  const reminded = React.useMemo(
    () => new Set(reminders.list.map((r) => r.id)),
    [reminders.list]
  );

  const [dayOffset, setDayOffset] = React.useState(0);
  const today = midnight(now);
  const dayStart = new Date(today).setDate(new Date(today).getDate() + dayOffset);
  // The list wants what is on and what follows; the hour keeps it in step.
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const { schedulesFor } = live;
  const schedules = React.useMemo(
    () =>
      guide
        ? schedulesFor(dayStart, dayStart + GUIDE_SPAN)
        : schedulesFor(hour - HOUR_MS, hour + 12 * HOUR_MS),
    [schedulesFor, guide, dayStart, hour]
  );

  const [active, setActive] = React.useState(0);
  const [at, setAt] = React.useState(now);
  const following = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => () => clearTimeout(following.current), []);
  const [jumps, setJumps] = React.useState(0);
  const place = (row: number, time = at) => {
    clearTimeout(following.current);
    setActive(row);
    setAt(time);
    setJumps((n) => n + 1);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only a jump or another view moves the keys
  const focusFrom = React.useMemo(() => ({ row: active, at }), [jumps, guide]);
  const follow = (row: number, time = at) => {
    rememberChannel(channels[row]?.Id);
    clearTimeout(following.current);
    following.current = setTimeout(() => {
      setActive(row);
      setAt(time);
    }, DETAILS_DELAY_MS);
  };

  const root = React.useRef<HTMLDivElement>(null);
  const find = (selector: string) =>
    root.current?.querySelector<HTMLElement>(selector) ?? null;
  const focusChannels = () => {
    const box = find('[data-ui=guide], [data-ui=channel-list]');
    if (box) focusOn(box);
  };
  // Closing the drawer puts the keys back in the guide.
  const closeDrawer = () => {
    setDrawer(false);
    setTimeout(focusChannels);
  };

  // Each group opens on the channel last moved to, where it holds it.
  const [placedFor, setPlacedFor] = React.useState<string | null>(null);
  if (channels.length && placedFor !== group) {
    setPlacedFor(group);
    const index = channels.findIndex((c) => c.Id === lastChannelId());
    place(Math.max(0, index), now);
  }
  React.useEffect(() => {
    if (placedFor) setTimeout(focusChannels);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per group placed
  }, [placedFor]);

  const shown = channels[active] as BaseItemDto | undefined;

  // Channels the guide leaves out ask their Xtream provider, around the one on show.
  React.useEffect(() => {
    const near = channels.slice(Math.max(0, active - 4), active + 10);
    const timer = window.setTimeout(
      () => void fillShortEpg(near.map((c) => c.Id!).filter(Boolean)),
      400
    );
    return () => window.clearTimeout(timer);
  }, [channels, active]);

  // Multi-View, here and from the player, picks from the group on show.
  const lineup = React.useMemo(
    () =>
      channels.flatMap((c) => {
        const url = extrasOf(c)?.url;
        return url
          ? [{ name: c.Name ?? '', number: c.ChannelNumber ?? null, url, id: c.Id }]
          : [];
      }),
    [channels]
  );
  React.useEffect(() => setMultiViewLineup(lineup), [lineup]);
  const multiView = hasMultiView()
    ? () => {
        setDrawer(false);
        const url = shown && extrasOf(shown)?.url;
        openMultiView({
          playing: url ? { url, name: shown?.Name ?? '' } : undefined,
          channels: lineup,
        });
      }
    : undefined;
  const shownProgrammes = shown ? schedules.get(shown.Id!) : undefined;

  const watch = (channel: BaseItemDto) => {
    const url = extrasOf(channel)?.url;
    if (!url) return;
    noteChannelPlayed(user.Id!, channel.Id!);
    rememberChannel(channel.Id);
    playIptv(url, channel.Name ?? '', true);
  };
  const remind = (programme: BaseItemDto) => {
    const time = (programme.StartDate && airTime(programme.StartDate)) ?? '';
    if (reminders.toggle(programme)) toast.success(t`You'll be reminded at ${time}`);
    else toast(t`Reminder removed`);
  };
  // One on now plays its channel, and a later one sets a reminder.
  const playFromGuide = (channel: BaseItemDto, programme?: BaseItemDto) => {
    if (!programme || (startOf(programme) <= now && now < endOf(programme))) watch(channel);
    else if (startOf(programme) > now) remind(programme);
  };

  // A remote's digits go to the channel with that number, in All channels
  // where the group lacks it.
  const goToNumber = async (number: string) => {
    const index = channels.findIndex((c) => c.ChannelNumber === number);
    if (index >= 0) {
      rememberChannel(channels[index]?.Id);
      place(index);
      focusChannels();
      return true;
    }
    const channel = live.channelsOf(ALL).find((c) => c.ChannelNumber === number);
    if (!channel) return false;
    rememberChannel(channel.Id);
    chooseGroup(ALL);
    return true;
  };
  const numbers = useNumberEntry(goToNumber, (text) => toast(text));
  useAction('player.jump', (digit) => {
    if (isTextField(document.activeElement) || drawer) return false;
    numbers.type(digit);
  });
  const onDigit = (e: React.KeyboardEvent) => {
    const keyed = (e.target as Element).closest('[role=grid], [role=listbox]');
    if (!keyed || !/^[0-9]$/.test(e.key)) return;
    e.preventDefault();
    numbers.type(e.key);
  };
  // Up from the first channel: the group above them.
  const leaveUp = () => {
    const target = find('[data-ui=live-group-button]');
    if (target) focusOn(target);
  };

  /** The game a programme shows, and the other channels showing it. */
  const matchBoard = (programme: BaseItemDto | undefined, channel: BaseItemDto) => {
    const fixture = matchOf(programme);
    if (!fixture) return undefined;
    const others = live.alsoOn(fixture, channel.Id);
    return (
      <MatchBoard
        fixture={fixture}
        hideScores={sports.hideScores}
        alsoOn={
          others.length > 0 && (
            <div data-ui="match-also-on" className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[--muted]">
                <Trans>Also on</Trans>
              </span>
              {others.slice(0, 4).map((other) => (
                <Button
                  key={other.Id}
                  size="sm"
                  intent="gray-subtle"
                  className="rounded-full"
                  onClick={() => {
                    const index = channels.findIndex((c) => c.Id === other.Id);
                    if (index >= 0) place(index);
                    watch(other);
                  }}
                >
                  {other.Name}
                </Button>
              ))}
            </div>
          )
        }
      />
    );
  };

  const days = dayOffsets(today, live.range).map((offset) => ({
    value: offset,
    label: dayName(offset, new Date(today).setDate(new Date(today).getDate() + offset)),
  }));
  const drawerActions = (
    <>
      <Button
        size="sm"
        intent="gray-subtle"
        rounded
        leftIcon={guide ? <BiListUl className="text-lg" /> : <BiGridAlt className="text-lg" />}
        onClick={() => chooseView(guide ? 'list' : 'guide')}
      >
        {guide ? <Trans>List</Trans> : <Trans>Guide</Trans>}
      </Button>
      {multiView && (
        <Button
          data-ui="iptv-multiview"
          size="sm"
          intent="gray-subtle"
          rounded
          leftIcon={<BiWindows className="text-lg" />}
          onClick={multiView}
        >
          <Trans>Multi-View</Trans>
        </Button>
      )}
      <Button
        data-ui="iptv-manage"
        size="sm"
        intent="gray-subtle"
        rounded
        leftIcon={<BiCog className="text-lg" />}
        onClick={() => {
          setDrawer(false);
          onManage();
        }}
      >
        <Trans>IPTV playlists</Trans>
      </Button>
      <Button
        data-ui="iptv-refresh"
        size="sm"
        intent="gray-subtle"
        rounded
        loading={store.busy || store.epgBusy}
        leftIcon={<BiRefresh className="text-lg" />}
        onClick={() => void refreshPlaylists().then(() => store.refreshEpg())}
      >
        <Trans>Refresh</Trans>
      </Button>
      {onServer && (
        <Button
          size="sm"
          intent="gray-subtle"
          rounded
          leftIcon={<BiServer className="text-lg" />}
          onClick={onServer}
        >
          <Trans>Server TV</Trans>
        </Button>
      )}
      {guide && days.length > 1 && (
        <DayPicker
          days={days}
          value={dayOffset}
          onChange={(offset) => {
            setDayOffset(offset);
            place(active, new Date(now).setDate(new Date(now).getDate() + offset));
          }}
        />
      )}
    </>
  );

  // On the rail: the pinned groups, Multi-View, then the playlists' own.
  const hasMulti = !!multiView;
  const railEntries = React.useMemo(
    (): RailEntry[] => [
      ...groupSizes
        .filter((g) => g.id in PINNED)
        .map((g) => ({ id: g.id, name: g.name, icon: PINNED[g.id] })),
      ...(hasMulti
        ? [{ id: MULTI_VIEW, name: t`Multi-View`, icon: <BiWindows /> }]
        : []),
      ...groupSizes
        .filter((g) => !(g.id in PINNED))
        .map((g) => ({ id: g.id, name: g.name, count: g.count })),
    ],
    [groupSizes, hasMulti]
  );
  const chooseLatest = useLatest((id: string) =>
    id === MULTI_VIEW ? multiView?.() : chooseGroup(id)
  );
  const chooseRail = React.useCallback(
    (id: string) => chooseLatest.current(id),
    [chooseLatest]
  );
  const railActions = (
    <>
      <RailAction
        icon={guide ? <BiListUl /> : <BiGridAlt />}
        label={guide ? <Trans>List</Trans> : <Trans>Guide</Trans>}
        onPress={() => chooseView(guide ? 'list' : 'guide')}
      />
      <RailAction
        data-ui="iptv-refresh"
        icon={<BiRefresh />}
        busy={store.busy || store.epgBusy}
        label={<Trans>Refresh</Trans>}
        onPress={() => void refreshPlaylists().then(() => store.refreshEpg())}
      />
      <RailAction
        data-ui="iptv-manage"
        icon={<BiCog />}
        label={<Trans>IPTV playlists</Trans>}
        onPress={onManage}
      />
      {onServer && (
        <RailAction icon={<BiServer />} label={<Trans>Server TV</Trans>} onPress={onServer} />
      )}
    </>
  );
  const rail = railed && (
    <GroupRail
      className="w-52 flex-none xl:w-60"
      entries={railEntries}
      selected={group}
      onChoose={chooseRail}
      actions={railActions}
      onRight={focusChannels}
    />
  );
  // Left from the guide's start: into the rail where it shows, else the drawer.
  const toGroups = () => {
    const target = find('[data-ui=live-rail] [aria-current=true]');
    if (target) focusOn(target);
    else setDrawer(true);
  };
  // The page beside the rail, or the whole page without one.
  const framed = (shape: View, node: React.ReactNode, extra?: string) =>
    railed ? (
      <div
        ref={root}
        data-ui="live-tv"
        data-source="iptv"
        data-view={shape}
        className={cn(PAGE, 'flex-row gap-4')}
        onKeyDown={onDigit}
      >
        {rail}
        <div className={cn('flex min-w-0 flex-1 flex-col', extra)}>{node}</div>
      </div>
    ) : (
      <div
        ref={root}
        data-ui="live-tv"
        data-source="iptv"
        data-view={shape}
        className={cn(PAGE, extra)}
        onKeyDown={onDigit}
      >
        {node}
        {drawerShown}
      </div>
    );

  const numberShown = numbers.typed && (
    <NumberEntry typed={numbers.typed} className="fixed z-50" />
  );
  const drawerShown = (
    <GroupDrawer
      open={drawer}
      groups={groupSizes}
      selected={group}
      actions={drawerActions}
      onSelect={chooseGroup}
      onClose={closeDrawer}
    />
  );
  const empty = !channels.length && (
    <div className="flex flex-col items-start gap-3 p-4 text-[--muted]">
      {store.loaded && !store.channels.length ? (
        <>
          <p>
            <Trans>Add a playlist to watch its channels.</Trans>
          </p>
          <Button intent="white" rounded onClick={onManage}>
            <Trans>IPTV playlists</Trans>
          </Button>
        </>
      ) : (
        <Button intent="gray-subtle" rounded onClick={() => setDrawer(true)}>
          {groupName}
        </Button>
      )}
    </div>
  );
  const groupButton = (
    <GroupButton name={groupName} onOpen={() => setDrawer(true)} onDown={focusChannels} />
  );

  // Why a channel shows no programmes: no guide address, or the guide failed.
  const epgError = store.epgError;
  const noGuide = !store.playlists.some((p) => p.epgUrl)
    ? t`This playlist names no guide. Add its XMLTV address in IPTV playlists.`
    : store.epgBusy
      ? t`Loading the guide…`
      : epgError
        ? t`The guide didn't load: ${epgError}`
        : undefined;

  if (guide) {
    const programme = programmeAt(shownProgrammes, at);
    const next =
      shownProgrammes && programme
        ? shownProgrammes.find((p) => startOf(p) >= endOf(programme))
        : undefined;
    const isPlaying = docked && !!shown && playingId === shown.Id;
    const preview = (
      <Preview
        channel={shown}
        programme={programme}
        playing={docked}
        onPress={() => (docked ? expandPlayback() : shown && watch(shown))}
        className={sideBySide ? 'h-full w-auto flex-none' : 'w-full flex-none'}
      />
    );
    return framed(
      'guide',
      <>
        {numberShown}
        {!sideBySide && preview}
        <div
          data-ui="live-top"
          className={cn('flex flex-none gap-4', sideBySide && 'h-[31%] min-h-36')}
        >
          {sideBySide && preview}
          <NowPanel
            className="flex-1"
            channel={shown}
            programme={programme}
            next={next}
            now={now}
            playing={isPlaying}
            reminded={reminders.has(programme?.Id)}
            noGuide={noGuide}
          >
            {shown && matchBoard(programme, shown)}
          </NowPanel>
        </div>
        {empty || (
          <div data-nav-start className="flex min-h-0 flex-1 flex-col pb-3">
            <Guide
              className="min-h-0 flex-1"
              channels={channels}
              total={channels.length}
              schedules={schedules}
              dayStart={dayStart}
              now={now}
              placed={focusFrom}
              playingId={playingId}
              onFocus={(next) => follow(next.row, next.at)}
              onPlay={playFromGuide}
              onRange={noRange}
              onLeaveUp={leaveUp}
              reminded={reminded}
              menu={false}
              hideScores={sports.hideScores}
              corner={railed ? undefined : groupButton}
              earliest={Math.max(now, dayStart)}
              onLeaveStart={toGroups}
            />
          </div>
        )}
      </>,
      'gap-3'
    );
  }

  const current = shownProgrammes ? airingAt(shownProgrammes, now) : undefined;
  return framed(
    'list',
    <>
      {numberShown}
      {!railed && <div className="flex flex-none items-center">{groupButton}</div>}
      {!sideBySide && docked && (
        <Preview playing onPress={expandPlayback} className="flex-none" />
      )}
      <div className="flex min-h-0 flex-1 gap-8">
        <div
          data-nav-start
          className="flex min-h-0 min-w-0 flex-1 flex-col lg:max-w-md xl:max-w-xl"
        >
          {empty || (
            <ChannelList
              className="min-h-0 flex-1"
              channels={channels}
              total={channels.length}
              schedules={schedules}
              now={now}
              placed={focusFrom}
              playingId={playingId}
              onActive={follow}
              onLeaveUp={leaveUp}
              onPlay={watch}
              onRange={noRange}
              menu={false}
              hideScores={sports.hideScores}
            />
          )}
        </div>
        {sideBySide && (
          <aside
            data-ui="live-side"
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto pb-6"
          >
            <Preview
              channel={shown}
              programme={current}
              playing={docked}
              onPress={() => (docked ? expandPlayback() : shown && watch(shown))}
              className="w-[min(100%,64dvh)] flex-none"
            />
            {shown && (
              <ChannelDetails
                channel={shown}
                programmes={shownProgrammes}
                now={now}
                playing={docked && playingId === shown.Id}
                onWatch={() => watch(shown)}
                favourite={!!shown.UserData?.IsFavorite}
                onFavourite={() => store.toggleFav(shown.Id!)}
              >
                {matchBoard(current, shown)}
              </ChannelDetails>
            )}
          </aside>
        )}
      </div>
    </>,
    'gap-4'
  );
}
