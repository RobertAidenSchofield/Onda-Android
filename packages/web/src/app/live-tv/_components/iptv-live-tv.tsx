import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiCog, BiRefresh } from 'react-icons/bi';
import { toast } from 'sonner';
import { Button } from '@aiostreams/ui/button';
import { Combobox } from '@aiostreams/ui/combobox';
import { useMediaQuery } from '@aiostreams/ui/hooks/media-query';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { airTime } from '@/lib/format';
import {
  expandPlayback,
  usePlayback,
} from '@/lib/playback/session';
import {
  focusOn,
  isTextField,
  pickOnFocus,
  useAction,
} from '@/lib/input';
import { PageHeader } from '@/components/shell/page';
import { fitsAsPills, PillTabs } from '@/components/pill-tabs';
import {
  ALL,
  FAVOURITES,
  RECENT,
  airingAt,
  endOf,
  lastChannelId,
  lastGroup,
  lastView,
  matchOf,
  noteChannelPlayed,
  rememberChannel,
  rememberGroup,
  rememberView,
  startOf,
  useNow,
  useReminders,
  type LiveView,
} from '@/features/live-tv/live-tv';
import { ChannelList } from '@/features/live-tv/channel-list';
import { NumberEntry, useNumberEntry } from '@/features/live-tv/channel-number';
import {
  MATCHES,
  extrasOf,
  playIptv,
  useIptvLive,
} from '@/features/live-tv/iptv-live';
import {
  refreshIptvIfStale,
  refreshPlaylists,
} from '@/features/live-tv/iptv-store';
import {
  useScoreboards,
  useSportsPreferences,
  type SportsFixture,
} from '@/features/sports/sports';
import { MatchBoard } from '@/features/sports/match-badge';
import { ChannelDetails, Preview, ProgrammeDetails } from './channel-details';
import { Guide, programmeAt } from './guide';
import { DayPicker, dayName, dayOffsets, midnight } from './day-picker';
import { PAGE, WIDE } from './page-frame';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const OWN_GROUPS = new Set([MATCHES, FAVOURITES, RECENT, ALL]);
/** Moving through the list waits this long before the details follow. */
const DETAILS_DELAY_MS = 150;
const noRange = () => {};

/**
 * Live TV from the app's own IPTV playlists, drawn as a server's: the guide,
 * groups and preview, with the fixtures followed in Sports marked on the
 * programmes that show them and the other channels showing each.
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
  const wide = useMediaQuery(WIDE);
  React.useEffect(() => void refreshIptvIfStale(), []);

  const [requested, setRequested] = React.useState(lastGroup);
  const group = groups.some((g) => g.id === requested)
    ? requested
    : (groups.find((g) => g.id === MATCHES) ?? groups.find((g) => g.id === ALL))!
        .id;
  const chooseGroup = (next: string) => {
    rememberGroup(next);
    setRequested(next);
    setPlacedFor(null);
  };
  const channels = React.useMemo(() => live.channelsOf(group), [live, group]);

  const [view, setView] = React.useState<LiveView>(() => lastView() ?? 'guide');
  const guide = wide && view === 'guide' && live.hasGuide;

  // What plays in the preview, which a channel row marks.
  const playing = usePlayback();
  const dockedLink =
    playing?.mini && 'link' in playing ? playing.link : undefined;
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
  const dayStart = new Date(today).setDate(
    new Date(today).getDate() + dayOffset
  );
  // The list wants what is on and what follows; the hour keeps it in step.
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const { schedulesFor } = live;
  const schedules = React.useMemo(
    () =>
      guide
        ? schedulesFor(dayStart, dayStart + DAY_MS)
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

  // Each group opens on the channel last moved to, where it holds it.
  const [placedFor, setPlacedFor] = React.useState<string | null>(null);
  if (channels.length && placedFor !== group) {
    setPlacedFor(group);
    const index = channels.findIndex((c) => c.Id === lastChannelId());
    place(Math.max(0, index), now);
  }

  const shown = channels[active] as BaseItemDto | undefined;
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
    if (reminders.toggle(programme))
      toast.success(t`You'll be reminded at ${time}`);
    else toast(t`Reminder removed`);
  };
  // One on now plays its channel, and a later one sets a reminder.
  const playFromGuide = (channel: BaseItemDto, programme?: BaseItemDto) => {
    if (!programme || (startOf(programme) <= now && now < endOf(programme)))
      watch(channel);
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
    const channel = live
      .channelsOf(ALL)
      .find((c) => c.ChannelNumber === number);
    if (!channel) return false;
    rememberChannel(channel.Id);
    chooseGroup(ALL);
    return true;
  };
  const numbers = useNumberEntry(goToNumber, (text) => toast(text));
  useAction('player.jump', (digit) => {
    if (isTextField(document.activeElement)) return false;
    numbers.type(digit);
  });
  const onDigit = (e: React.KeyboardEvent) => {
    const keyed = (e.target as Element).closest('[role=grid], [role=listbox]');
    if (!keyed || !/^[0-9]$/.test(e.key)) return;
    e.preventDefault();
    numbers.type(e.key);
  };
  const leaveUp = () => {
    const target =
      find('[data-name=live-group] [aria-selected=true]') ??
      find('[data-ui=live-group-picker]');
    if (target) focusOn(target);
  };
  const leaveGuideUp = () => {
    const target = find('[data-ui=live-top] button');
    if (target) focusOn(target);
    else leaveUp();
  };

  /** The fixture, and buttons for the other channels that show it. */
  const matchBoard = (programme: BaseItemDto | undefined, channel: BaseItemDto) => {
    const fixture: SportsFixture | undefined = matchOf(programme);
    if (!fixture) return null;
    const others = live.alsoOn(fixture, channel.Id);
    return (
      <MatchBoard
        fixture={fixture}
        hideScores={sports.hideScores}
        alsoOn={
          others.length > 0 && (
            <div
              data-ui="match-also-on"
              className="flex min-w-0 flex-wrap items-center gap-2"
            >
              <span className="text-xs font-semibold uppercase tracking-wide text-[--muted]">
                <Trans>Also on</Trans>
              </span>
              {others.slice(0, 6).map((other) => (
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
    label: dayName(
      offset,
      new Date(today).setDate(new Date(today).getDate() + offset)
    ),
  }));
  const ownGroups = groups.filter((g) => OWN_GROUPS.has(g.id));
  const playlistGroups = groups.filter((g) => !OWN_GROUPS.has(g.id));
  const picked = !fitsAsPills(playlistGroups.map((g) => g.name));
  const pickerGroup = playlistGroups.some((g) => g.id === group)
    ? group
    : undefined;

  const header = (
    <header className="flex flex-none flex-col gap-6">
      <PageHeader
        title={<Trans>Live TV</Trans>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onServer && (
              <Button size="sm" intent="gray-subtle" rounded onClick={onServer}>
                <Trans>Server TV</Trans>
              </Button>
            )}
            <Button
              data-ui="iptv-manage"
              size="sm"
              intent="gray-subtle"
              rounded
              leftIcon={<BiCog className="text-lg" />}
              onClick={onManage}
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
              onClick={() =>
                void refreshPlaylists().then(() => store.refreshEpg())
              }
            >
              <Trans>Refresh</Trans>
            </Button>
            {picked && (
              <Combobox
                data-ui="live-group-picker"
                aria-label={t`Group`}
                placeholder={t`Groups`}
                emptyMessage={t`Nothing matches.`}
                keepOpenOnSelect={false}
                className="rounded-full"
                fieldClass="sm:w-64"
                options={playlistGroups.map((g) => ({
                  value: g.id,
                  label: g.name,
                  textValue: g.name,
                }))}
                value={pickerGroup ? [pickerGroup] : []}
                onValueChange={(next) => next[0] && chooseGroup(next[0])}
                {...pickOnFocus(undefined)}
              />
            )}
            {guide && (
              <DayPicker
                days={days}
                value={dayOffset}
                onChange={(offset) => {
                  setDayOffset(offset);
                  place(
                    active,
                    new Date(now).setDate(new Date(now).getDate() + offset)
                  );
                }}
              />
            )}
          </div>
        }
      />
      <div data-ui="live-controls" className="flex flex-col gap-3">
        <PillTabs
          name="live-group"
          options={(picked ? ownGroups : groups).map((g) => ({
            value: g.id,
            label: g.name,
          }))}
          value={group}
          onChange={chooseGroup}
        />
        {wide && live.hasGuide && (
          <PillTabs
            name="live-view"
            options={[
              { value: 'guide' as const, label: t`Guide` },
              { value: 'list' as const, label: t`Channels` },
            ]}
            value={view}
            onChange={(next) => {
              rememberView(next);
              setView(next);
            }}
          />
        )}
      </div>
    </header>
  );

  const numberShown = numbers.typed && (
    <NumberEntry typed={numbers.typed} className="fixed z-50" />
  );
  const empty = !channels.length && (
    <p className="p-4 text-[--muted]">
      {store.loaded && !store.channels.length ? (
        <Trans>Add a playlist to watch its channels.</Trans>
      ) : (
        <Trans>No channels in this group.</Trans>
      )}
    </p>
  );

  if (guide) {
    const programme = programmeAt(shownProgrammes, at);
    return (
      <div
        ref={root}
        data-ui="live-tv"
        data-source="iptv"
        data-view="guide"
        className={PAGE}
        onKeyDown={onDigit}
      >
        {numberShown}
        {header}
        <div
          data-ui="live-top"
          className="flex h-[min(34%,20rem)] flex-none gap-6"
        >
          {shown ? (
            <ProgrammeDetails
              className="flex-1 overflow-hidden"
              channel={shown}
              programme={programme}
              now={now}
              playing={docked && playingId === shown.Id}
              onWatch={() => watch(shown)}
              onFromStart={noRange}
              reminded={reminders.has(programme?.Id)}
              onRemind={() => programme && remind(programme)}
            >
              {matchBoard(programme, shown)}
            </ProgrammeDetails>
          ) : (
            <div className="flex-1" />
          )}
          <Preview
            channel={shown}
            programme={programme}
            playing={docked}
            onPress={() => (docked ? expandPlayback() : shown && watch(shown))}
            className="h-full w-auto flex-none"
          />
        </div>
        {empty || (
          <div data-nav-start className="flex min-h-0 flex-1 flex-col pb-4">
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
              onLeaveUp={leaveGuideUp}
              reminded={reminded}
              menu={false}
              hideScores={sports.hideScores}
            />
          </div>
        )}
      </div>
    );
  }

  const current = shownProgrammes ? airingAt(shownProgrammes, now) : undefined;
  return (
    <div
      ref={root}
      data-ui="live-tv"
      data-source="iptv"
      data-view="list"
      className={PAGE}
      onKeyDown={onDigit}
    >
      {numberShown}
      {header}
      {!wide && docked && (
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
        {wide && (
          <aside
            data-ui="live-side"
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto pb-6"
          >
            <Preview
              channel={shown}
              programme={current}
              playing={docked}
              onPress={() =>
                docked ? expandPlayback() : shown && watch(shown)
              }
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
    </div>
  );
}
