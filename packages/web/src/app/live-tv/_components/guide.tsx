import { t } from '@lingui/core/macro';
import React from 'react';
import { BiBell } from 'react-icons/bi';
import { cn } from '@aiostreams/ui/core/styling';
import { useSession } from '@/lib/jellyfin/session';
import { airTime, clockTime, dateFormat } from '@/lib/format';
import { dayName } from './day-picker';
import { move, runAction } from '@/lib/input';
import {
  airedShare,
  caughtUp,
  channelArt,
  endOf,
  matchOf,
  startOf,
} from '@/features/live-tv/live-tv';
import { MatchBadge } from '@/features/sports/match-badge';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { CachedImage } from '@/components/cached-image';
import { OVERSCAN, useKeyFocus } from '@/features/live-tv/channel-list';
import { useOpenItemMenu } from '@/components/media/item-menu';

const ROW = 72;
const RULER = 40;
const CHANNEL_COLUMN = 248;
const PX_PER_MINUTE = 5;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/**
 * A day's guide runs on into the next morning, as an IPTV player's does: late
 * at night there is still what follows to see, and to move to.
 */
export const GUIDE_SPAN = DAY + 6 * 60 * MINUTE;
const HALF_HOUR = 30 * MINUTE;
/** Programmes are drawn a chunk at a time, so a scroll redraws rows only now and then. */
const CHUNK_PX = 600;
/** Room kept between the active programme and the edges as keys move it. */
const EDGE_PX = 80;
/** How much of a programme at the right edge has to show before the guide scrolls to it. */
const READABLE_PX = 280;
const EDGE_ROWS = 2;
/** A programme this wide shows its times under its title, as on the Apple TV app. */
const TIMED_WIDTH = CHANNEL_COLUMN * 0.55;

const xOf = (at: number, dayStart: number) =>
  ((at - dayStart) / MINUTE) * PX_PER_MINUTE;

/** Where the keys are: a row, and a time its programme is found at. */
export interface GuideFocus {
  row: number;
  at: number;
}

/** Programme lengths, in half hours. */
const PLACEHOLDER_ROWS = [
  [2, 1, 3, 2, 2],
  [1, 2, 2, 3, 1],
  [3, 1, 2, 1, 2],
  [2, 2, 1, 2, 3],
];

export function GuidePlaceholder({ className }: { className?: string }) {
  const halfHour = 30 * PX_PER_MINUTE;
  return (
    <div
      aria-hidden
      data-ui="guide-placeholder"
      className={cn('animate-pulse overflow-hidden', className)}
    >
      <div style={{ height: RULER }} />
      {Array.from({ length: 12 }, (_, i) => (
        <div key={i} className="flex" style={{ height: ROW }}>
          <div
            className="flex flex-none py-[5px] pe-2.5"
            style={{ width: CHANNEL_COLUMN }}
          >
            <div className="flex-1 rounded-[14px] bg-white/5" />
          </div>
          {PLACEHOLDER_ROWS[i % PLACEHOLDER_ROWS.length].map((length, j) => (
            <div
              key={j}
              className="flex-none py-[5px] pe-2"
              style={{ width: length * halfHour }}
            >
              <div className="h-full rounded-2xl bg-white/[0.04]" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The programme at `at`, or the next one after it. */
export function programmeAt(
  programmes: BaseItemDto[] | undefined,
  at: number
): BaseItemDto | undefined {
  return programmes?.find((p) => endOf(p) > at);
}

/**
 * A day of programmes, channels down and time across. The grid keeps focus
 * itself and moves over its data with the keys, so a press reads no boxes.
 */
export function Guide({
  channels,
  total,
  schedules,
  dayStart,
  now,
  placed,
  playingId,
  onFocus,
  onPlay,
  onRange,
  onLeaveUp,
  reminded,
  menu = true,
  hideScores,
  corner,
  earliest,
  onLeaveStart,
  className,
}: {
  channels: BaseItemDto[];
  total: number;
  schedules: Map<string, BaseItemDto[]>;
  dayStart: number;
  now: number;
  placed: GuideFocus;
  playingId?: string;
  onFocus(focus: GuideFocus): void;
  onPlay(channel: BaseItemDto, programme?: BaseItemDto): void;
  onRange(first: number, last: number): void;
  /** Up from the first row, which the page sends on to what is above. */
  onLeaveUp(): void;
  reminded: ReadonlySet<string>;
  /** The server's item menu on a long press; off for channels no server knows. */
  menu?: boolean;
  /** Keeps matched fixtures' scores back. */
  hideScores?: boolean;
  /** Drawn in the corner above the channels, such as the group shown. */
  corner?: React.ReactNode;
  /**
   * The earliest the keys go, epoch millis; Left from there calls
   * `onLeaveStart`, as an IPTV player opens its groups.
   */
  earliest?: number;
  onLeaveStart?: () => void;
  className?: string;
}) {
  const scroller = React.useRef<HTMLDivElement>(null);
  const [view, setView] = React.useState({
    top: 0,
    left: 0,
    width: 0,
    height: 0,
  });
  const openMenu = useOpenItemMenu();
  const dayEnd = dayStart + GUIDE_SPAN;
  const width = CHANNEL_COLUMN + xOf(dayEnd, dayStart);
  const [keys, setFocus] = useKeyFocus(placed, onFocus);
  const focus = { row: Math.min(keys.row, channels.length - 1), at: keys.at };

  // Titles of the programmes the left edge cuts, moved into sight; again after each draw.
  const stuck = React.useRef(new Set<HTMLElement>());
  React.useLayoutEffect(() => {
    if (scroller.current) stickTitles(scroller.current, stuck.current);
  });
  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      stickTitles(el, stuck.current);
      setView((last) =>
        last.top === el.scrollTop &&
        last.left === el.scrollLeft &&
        last.width === el.clientWidth &&
        last.height === el.clientHeight
          ? last
          : {
              top: el.scrollTop,
              left: el.scrollLeft,
              width: el.clientWidth,
              height: el.clientHeight,
            }
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, []);

  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(
    total - 1,
    Math.ceil((view.top + view.height) / ROW) + OVERSCAN
  );
  const latestRange = React.useRef(onRange);
  latestRange.current = onRange;
  React.useEffect(() => {
    latestRange.current(first, last);
  }, [first, last]);

  // A day opens on the time the focus is at, which is now for today.
  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, xOf(focus.at - HALF_HOUR, dayStart));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayStart]);

  const focusChannel = channels[focus.row];
  const focused = programmeAt(
    focusChannel && schedules.get(focusChannel.Id!),
    focus.at
  );
  const focusStart = focused ? Math.max(startOf(focused), dayStart) : focus.at;
  const focusEnd = focused ? Math.min(endOf(focused), dayEnd) : focus.at;
  const focusSpan = React.useRef({ start: focusStart, end: focusEnd });
  focusSpan.current = { start: focusStart, end: focusEnd };

  // Follows the focus only as it moves: a scroll that loads other rows' programmes leaves it be.
  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !el.clientHeight) return;
    const top = focus.row * ROW;
    const margin = EDGE_ROWS * ROW;
    const visible = el.clientHeight - RULER;
    if (top - margin < el.scrollTop) el.scrollTop = Math.max(0, top - margin);
    else if (top + ROW + margin > el.scrollTop + visible)
      el.scrollTop = top + ROW + margin - visible;
    // Only a programme out of sight moves the time, so up and down keep it.
    const from = xOf(focusSpan.current.start, dayStart);
    const to = xOf(focusSpan.current.end, dayStart);
    const shown = el.clientWidth - CHANNEL_COLUMN;
    // A programme starting near the right edge shows enough of itself to read.
    const cut =
      from > el.scrollLeft &&
      to > el.scrollLeft + shown &&
      el.scrollLeft + shown - from < Math.min(to - from, READABLE_PX);
    if (
      cut ||
      to < el.scrollLeft + EDGE_PX ||
      from > el.scrollLeft + shown - EDGE_PX
    )
      el.scrollLeft = Math.max(0, from - EDGE_PX);
  }, [focus.row, focus.at, dayStart]);

  const go = (row: number, at = focus.at) =>
    setFocus({ row: Math.max(0, Math.min(total - 1, row)), at });
  const step = (sign: number) => {
    if (sign < 0 && onLeaveStart) {
      const from = Math.max(earliest ?? dayStart, dayStart);
      if ((focused ? focusStart : focus.at - HALF_HOUR) <= from)
        return onLeaveStart();
    }
    const programmes = focusChannel && schedules.get(focusChannel.Id!);
    if (!programmes?.length || !focused) {
      const at = focus.at + sign * HALF_HOUR;
      if (at < dayStart) return move('left');
      if (at < dayEnd) go(focus.row, at);
      return;
    }
    const index = programmes.indexOf(focused);
    const next = programmes[index + sign];
    if (!next || endOf(next) <= dayStart || startOf(next) >= dayEnd) {
      if (sign < 0) move('left');
      return;
    }
    go(focus.row, Math.max(startOf(next), dayStart));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // A control in the corner keeps its own keys.
    if (e.target !== e.currentTarget) return;
    const pageRows = Math.max(1, Math.floor((view.height - RULER) / ROW) - 1);
    switch (e.key) {
      case 'ArrowDown':
        if (focus.row < total - 1) go(focus.row + 1);
        break;
      case 'ArrowUp':
        if (focus.row > 0) go(focus.row - 1);
        else onLeaveUp();
        break;
      case 'ArrowLeft':
        step(-1);
        break;
      case 'ArrowRight':
        step(1);
        break;
      case 'PageDown':
        go(focus.row + pageRows);
        break;
      case 'PageUp':
        go(focus.row - pageRows);
        break;
      case 'Enter':
      case ' ':
        if (focusChannel) onPlay(focusChannel, focused);
        break;
      case 'Escape':
        runAction('back');
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const pointed = (target: EventTarget) => {
    const cell = (target as Element).closest<HTMLElement>('[data-row]');
    if (!cell) return null;
    const row = Number(cell.dataset.row);
    const at = cell.dataset.at ? Number(cell.dataset.at) : focus.at;
    return { row, at };
  };

  const left = (Math.floor(view.left / CHUNK_PX) - 1) * CHUNK_PX;
  const right = (Math.ceil((view.left + view.width) / CHUNK_PX) + 1) * CHUNK_PX;
  const rows: React.ReactNode[] = [];
  for (let i = first; i <= last; i++) {
    const channel = channels[i];
    rows.push(
      <GuideRow
        key={channel?.Id ?? `loading-${i}`}
        index={i}
        channel={channel}
        programmes={channel && schedules.get(channel.Id!)}
        dayStart={dayStart}
        left={left}
        right={right}
        now={now}
        focusAt={i === focus.row ? focusStart : undefined}
        playing={!!channel && channel.Id === playingId}
        reminded={reminded}
        hideScores={hideScores}
      />
    );
  }

  // The same element while nothing in it changes, so the ruler draws again only when it must.
  const today = midnightOf(now);
  const shownCorner = React.useMemo(
    () => corner ?? <Corner dayStart={dayStart} now={today} />,
    [corner, dayStart, today]
  );
  // Hidden once scrolled under the channels, which no longer draw over it.
  const nowX =
    now >= dayStart && now < dayEnd && xOf(now, dayStart) >= view.left
      ? xOf(now, dayStart)
      : null;
  return (
    <div
      ref={scroller}
      data-ui="guide"
      // Time runs left to right, as cells are placed from the left.
      dir="ltr"
      role="grid"
      tabIndex={0}
      data-focus="own"
      aria-label={t`Guide`}
      aria-rowcount={total}
      // One surface with the sticky channels and times that hide what scrolls under them.
      className={cn(
        // Strict containment keeps a move's relayout inside the guide, which matters on a TV box.
        'relative overflow-auto overscroll-contain rounded-xl bg-[--background] [contain:strict] [scrollbar-width:thin]',
        className
      )}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        const at = pointed(e.target);
        const channel = at && channels[at.row];
        if (!at || !channel) return;
        go(at.row, at.at);
        onPlay(channel, programmeAt(schedules.get(channel.Id!), at.at));
      }}
      onContextMenu={(e) => {
        const at = pointed(e.target);
        const channel = channels[at?.row ?? focus.row];
        if (!channel || !openMenu || !menu) return;
        e.preventDefault();
        openMenu({ item: channel }, e);
      }}
    >
      <div className="relative" style={{ width, height: RULER + total * ROW }}>
        <Ruler
          dayStart={dayStart}
          left={left}
          right={right}
          corner={shownCorner}
          nowX={nowX}
          now={now}
        />
        {rows}
        {nowX !== null && (
          <div
            data-ui="guide-now"
            aria-hidden
            className="pointer-events-none absolute z-[1] w-0.5 bg-[rgb(var(--color-brand-400))] opacity-85"
            style={{
              left: CHANNEL_COLUMN + nowX,
              top: RULER,
              height: total * ROW,
            }}
          />
        )}
      </div>
    </div>
  );
}

/** A title's room from its cell's start, and the room it leaves at the cell's end. */
const TITLE_INSET = 12;
const TITLE_END = 48;

/**
 * Moves the title of each programme that began before the left edge along to
 * stay beside the channels, until its end leaves no room. Only those cells
 * change: a variable on the guide restyled every cell on every scroll, which
 * a TV box feels.
 */
function stickTitles(scroller: HTMLElement, stuck: Set<HTMLElement>) {
  const edge = scroller.scrollLeft;
  const now = new Set<HTMLElement>();
  for (const cell of scroller.querySelectorAll<HTMLElement>(
    '[data-ui=guide-cell]'
  )) {
    const x = Number(cell.dataset.x);
    const w = Number(cell.dataset.w);
    if (!(x < edge && x + w > edge)) continue;
    const text = cell.querySelector<HTMLElement>('[data-name=text]');
    if (!text) continue;
    const inset = Math.max(
      TITLE_INSET,
      Math.min(edge - x + TITLE_INSET, w - TITLE_END)
    );
    text.style.paddingInlineStart = `${inset}px`;
    now.add(text);
  }
  for (const text of stuck)
    if (!now.has(text)) text.style.paddingInlineStart = '';
  stuck.clear();
  for (const text of now) stuck.add(text);
}

const midnightOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** The day over the channels, as the Apple TV app's guide has it: "Today · Sun 13 Dec". */
function Corner({ dayStart, now }: { dayStart: number; now: number }) {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const offset = Math.round((dayStart - today) / DAY);
  const date = dateFormat(SHORT_DAY).format(dayStart);
  const name =
    Math.abs(offset) <= 1 ? `${dayName(offset, dayStart)} · ${date}` : date;
  return (
    <span className="truncate ps-3 text-[13px] text-white/70">{name}</span>
  );
}

const SHORT_DAY: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
};

/** Room either side of the now pill, where the half hours it would cover step aside. */
const PILL_ROOM = 40;
/** About as wide as a half hour's label. */
const LABEL_WIDTH = 64;

const Ruler = React.memo(function Ruler({
  dayStart,
  left,
  right,
  corner,
  nowX,
  now,
}: {
  dayStart: number;
  left: number;
  right: number;
  corner?: React.ReactNode;
  nowX: number | null;
  now: number;
}) {
  const marks: React.ReactNode[] = [];
  for (let at = dayStart; at < dayStart + GUIDE_SPAN; at += HALF_HOUR) {
    const x = xOf(at, dayStart);
    if (x + xOf(dayStart + HALF_HOUR, dayStart) < left || x > right) continue;
    // A label runs right from its half hour; the pill sits either side of now.
    if (
      nowX !== null &&
      x < nowX + PILL_ROOM &&
      x + LABEL_WIDTH > nowX - PILL_ROOM
    )
      continue;
    const midnight =
      new Date(at).getHours() === 0 && new Date(at).getMinutes() === 0;
    marks.push(
      <span
        key={at}
        className="absolute top-0 flex h-full items-center gap-2 whitespace-nowrap text-[13px] tabular-nums text-white/60"
        style={{ left: CHANNEL_COLUMN + x }}
      >
        {clockTime(at)}
        {midnight && (
          <span className="text-white/45">
            {dateFormat(SHORT_DAY).format(at)}
          </span>
        )}
      </span>
    );
  }
  return (
    <div
      data-ui="guide-ruler"
      className="sticky top-0 z-[3] bg-[--background]"
      style={{ height: RULER }}
    >
      {marks}
      {nowX !== null && (
        <span
          data-ui="guide-now-pill"
          className="absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full bg-[rgb(var(--color-brand-400))] px-2.5 py-0.5 text-xs font-bold tabular-nums text-black"
          style={{ left: CHANNEL_COLUMN + nowX }}
        >
          {clockTime(now)}
        </span>
      )}
      <div
        className="sticky start-0 z-[2] flex h-full items-center bg-[--background]"
        style={{ width: CHANNEL_COLUMN }}
      >
        {corner}
      </div>
    </div>
  );
});

const GuideRow = React.memo(function GuideRow({
  index,
  channel,
  programmes,
  dayStart,
  left,
  right,
  now,
  focusAt,
  playing,
  reminded,
  hideScores,
}: {
  index: number;
  channel: BaseItemDto | undefined;
  programmes: BaseItemDto[] | undefined;
  dayStart: number;
  left: number;
  right: number;
  now: number;
  /** The start of the programme the keys are on, in this row. */
  focusAt?: number;
  playing: boolean;
  reminded: ReadonlySet<string>;
  hideScores?: boolean;
}) {
  const { client } = useSession();
  const dayEnd = dayStart + GUIDE_SPAN;
  const logo = channel && channelArt(client, channel, { maxWidth: 96 });
  const cells: React.ReactNode[] = [];
  for (const p of programmes ?? []) {
    const start = Math.max(startOf(p), dayStart);
    const end = Math.min(endOf(p), dayEnd);
    if (end <= start) continue;
    const x = xOf(start, dayStart);
    const w = xOf(end, dayStart) - x;
    if (x + w < left || x > right) continue;
    const airing = startOf(p) <= now && now < endOf(p);
    const gone = endOf(p) <= now && !caughtUp(p);
    const focused = focusAt === start;
    const match = matchOf(p);
    cells.push(
      <div
        key={p.Id}
        role="gridcell"
        aria-selected={focused}
        data-ui="guide-cell"
        data-row={index}
        data-at={start}
        data-airing={airing || undefined}
        data-catchup={caughtUp(p) || undefined}
        data-reminder={reminded.has(p.Id!) || undefined}
        data-match={match ? match.state : undefined}
        data-active={focused || undefined}
        // The Apple TV app's tiles: clear glass, a little brighter on air, and
        // the focused one a white card standing out of its row.
        className={cn(
          'absolute flex flex-col justify-center overflow-hidden rounded-2xl border text-start transition-[inset,background-color] duration-150',
          focused
            ? 'inset-y-0 z-[1] border-white/60 bg-white/95 text-[#0B0C10] shadow-[0_14px_28px_rgba(0,0,0,0.55)]'
            : cn(
                'inset-y-[5px] border-white/10 hover:bg-white/[0.16]',
                airing ? 'bg-white/[0.12]' : 'bg-white/[0.05]'
              ),
          !focused && endOf(p) <= now && (gone ? 'opacity-55' : 'opacity-80')
        )}
        style={
          {
            left: CHANNEL_COLUMN + x,
            width: Math.max(0, w - 8),
          } as React.CSSProperties
        }
        data-x={x}
        data-w={w}
      >
        <div data-name="text" className="pe-3">
          <p
            className={cn(
              'truncate text-[15px]',
              focused ? 'font-semibold' : 'font-medium'
            )}
          >
            {p.Name}
          </p>
          {match ? (
            <MatchBadge
              fixture={match}
              hideScores={hideScores}
              inverted={focused}
              className={focused ? 'text-black' : 'text-gray-200'}
            />
          ) : (
            w > TIMED_WIDTH && (
              <p
                className={cn(
                  'truncate text-[13px] tabular-nums',
                  focused ? 'text-[#44474D]' : 'text-white/60'
                )}
              >
                {reminded.has(p.Id!) && (
                  <BiBell aria-label={t`Reminder`} className="me-1 inline" />
                )}
                {p.StartDate && airTime(p.StartDate)}
                {p.EndDate && ` – ${airTime(p.EndDate)}`}
              </p>
            )
          )}
        </div>
        {focused && airing && (
          <span
            aria-hidden
            className="absolute inset-x-3 bottom-2 h-1 overflow-hidden rounded-full bg-black/15"
          >
            <span
              className="block h-full rounded-full bg-[#0B0C10]"
              style={{ width: `${airedShare(p, now) * 100}%` }}
            />
          </span>
        )}
      </div>
    );
  }
  const empty = channel && !programmes?.length;
  return (
    <div
      role="row"
      data-ui="guide-row"
      data-playing={playing || undefined}
      // Its own stacking context, so a move repaints the rows it changed and reuses the rest.
      className="absolute inset-x-0 z-0"
      style={{ top: RULER + index * ROW, height: ROW }}
    >
      <div
        data-ui="guide-channel"
        data-row={index}
        className="sticky start-0 z-[2] flex h-full bg-[--background] py-[5px] pe-2.5"
        style={{ width: CHANNEL_COLUMN }}
      >
        {channel ? (
          // A card, lifted while a programme of its row has the keys.
          <div
            className={cn(
              'flex min-w-0 flex-1 items-center gap-3 rounded-[14px] border px-2.5 transition-colors duration-150',
              focusAt !== undefined
                ? 'border-white/25 bg-white/15'
                : 'border-white/[0.08] bg-white/[0.05]'
            )}
          >
            <div className="relative flex size-10 flex-none items-center justify-center overflow-hidden rounded-[10px] bg-[#292929]">
              {logo && (
                <CachedImage
                  src={logo}
                  alt=""
                  className="h-full w-full object-contain p-1"
                />
              )}
              {playing && (
                <span className="absolute end-1 top-1 size-2 rounded-full bg-brand-500" />
              )}
            </div>
            <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">
              {channel.ChannelNumber && (
                <span className="me-2 text-[13px] font-medium tabular-nums text-white/50">
                  {channel.ChannelNumber}
                </span>
              )}
              {channel.Name}
            </span>
          </div>
        ) : (
          <div className="flex-1 animate-pulse rounded-[14px] bg-white/5" />
        )}
      </div>
      {cells}
      {empty && (
        <div
          role="gridcell"
          data-ui="guide-cell"
          data-row={index}
          data-active={focusAt !== undefined || undefined}
          data-focus-frame={focusAt !== undefined || undefined}
          className={cn(
            'absolute flex items-center overflow-hidden rounded-2xl border text-[15px]',
            focusAt !== undefined
              ? 'inset-y-0 border-white/25 bg-white/[0.18] text-white'
              : 'inset-y-[5px] border-white/10 bg-white/[0.05] text-white/50'
          )}
          style={
            {
              left: CHANNEL_COLUMN,
              width: xOf(dayEnd, dayStart) - 8,
            } as React.CSSProperties
          }
          data-x={0}
          data-w={xOf(dayEnd, dayStart)}
        >
          <span data-name="text" className="truncate">
            {t`No programme information`}
          </span>
        </div>
      )}
    </div>
  );
});
