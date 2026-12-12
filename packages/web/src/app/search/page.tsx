import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { toast } from 'sonner';
import {
  BiCog,
  BiHistory,
  BiMicrophone,
  BiPlay,
  BiPlayCircle,
  BiSearch,
  BiTv,
  BiX,
} from 'react-icons/bi';
import { Button, IconButton } from '@aiostreams/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@aiostreams/ui/context-menu';
import { TextInput } from '@aiostreams/ui/text-input';
import { cn } from '@aiostreams/ui/core/styling';
import { useDebounce } from '@aiostreams/ui/hooks/debounce';
import { currentHost, type Hearing } from '@/lib/hosts';
import { useAction } from '@/lib/input';
import { useSession } from '@/lib/jellyfin/session';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { useSearch, useSearchSuggestions } from '@/lib/jellyfin/queries';
import {
  useLiveTvShown,
  useNow,
  useSchedules,
} from '@/features/live-tv/live-tv';
import { settings, useSetting } from '@/lib/settings';
import { linkProblem, parseLink, type PlayLink } from '@/lib/playback/links';
import { useSearchHistory } from './search-history';
import { cardImages, cardShape, animatedPosterOf } from '@/lib/artwork/urls';
import { itemSubtitle, progressOf } from '@/lib/format';
import { href, itemPath, navigate, to } from '@/lib/paths';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { PageBody } from '@/components/shell/page';
import { MixedGrid } from '@/components/media/mixed-grid';
import { CardPreviewHost } from '@/components/media/card-preview';
import { ChannelCard } from '@/features/live-tv/channel-card';
import { BATCH } from '@/features/live-tv/channel-list';
import { MediaRow } from '@/components/media/media-row';
import { PosterCard } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import { PeopleRow } from '@/components/media/people';
import {
  useDiscoverSearch,
  type DiscoverHit,
} from '@/features/search/tmdb-search';
import { logoSrc, useIptvStore } from '@/features/live-tv/iptv-store';

const SUGGESTIONS = 5;

type SearchFilter = 'all' | 'movies' | 'shows' | 'channels';

const FILTER_OPTIONS: { id: SearchFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'movies', label: 'Movies' },
  { id: 'shows', label: 'Shows' },
  { id: 'channels', label: 'Live TV' },
];

function normQuery(text: string): string {
  return nameWords(text).join(' ');
}

function nameWords(text: string): string[] {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

export function SearchPage({ initialTerm }: { initialTerm: string }) {
  const { client, user } = useSession();
  const [term, setTerm] = React.useState(initialTerm);
  // A term picked rather than typed, which searches at once and suggests nothing.
  const [chosen, setChosen] = React.useState(initialTerm);
  const typed = term.trim();
  const debounced = useDebounce(typed, 400);
  // A link plays rather than searches, and isn't kept as a recent search.
  const link = React.useMemo(() => parseLink(typed), [typed]);
  const query = link ? '' : typed === chosen ? typed : debounced;
  const [combine] = useSetting(settings.interface.combineSearch);
  const [filter, setFilter] = React.useState<SearchFilter>('all');
  const iptv = useIptvStore();
  // One search per kind, so neither fills the other's result limit.
  const mixed = useSearch(query, 'Movie,Series', combine);
  const movies = useSearch(query, 'Movie', !combine);
  const shows = useSearch(query, 'Series', !combine);
  const people = useSearch(query, 'Person');
  const live = useLiveTvShown();
  const channels = useSearch(query, 'TvChannel', live);
  // A server's own library also finds these, where catalogs list none.
  const { stock } = useServerInfo();
  const collections = useSearch(query, 'BoxSet', stock);
  const episodes = useSearch(query, 'Episode', stock);
  const collectionItems = collections.isPlaceholderData
    ? []
    : (collections.data?.Items ?? []);
  const episodeItems = episodes.isPlaceholderData
    ? []
    : (episodes.data?.Items ?? []);
  const suggesting = typed !== chosen && !link;
  const suggestions = useSearchSuggestions(
    useDebounce(typed, 200),
    SUGGESTIONS,
    suggesting
  );
  const history = useSearchHistory(user.Id!);
  const choose = (picked: string) => {
    const next = picked.trim();
    setTerm(next);
    setChosen(next);
    history.add(next);
  };
  const voice = useVoice(choose, setTerm);
  // A remote reaches the microphone in one press, and the keyboard only on Select.
  const voiceFirst = !!voice && !!currentHost().tv;

  // Keeps the term in the address, so back returns to the same results.
  React.useEffect(() => {
    if (query !== initialTerm) {
      navigate(to.search(query), { replace: true });
    }
  }, [query, initialTerm]);

  const hints =
    suggesting && typed.length >= 2
      ? (suggestions.data?.SearchHints ?? [])
      : [];
  useKeyboardCompletions(hints.map((h) => h.Name ?? '').filter(Boolean));
  const searching = query.length >= 2;
  // The kinds answer at different speeds, so a row never shows the last term.
  const movieItems = movies.isPlaceholderData ? [] : (movies.data?.Items ?? []);
  const showItems = shows.isPlaceholderData ? [] : (shows.data?.Items ?? []);
  const moviesLoading = movies.isLoading || movies.isPlaceholderData;
  const showsLoading = shows.isLoading || shows.isPlaceholderData;
  // Only people the term names; a search also matches aliases and near spellings.
  const queryWords = nameWords(query);
  const named = (people.isPlaceholderData ? [] : (people.data?.Items ?? []))
    .map((person) => ({ person, words: nameWords(person.Name ?? '') }))
    .filter(({ words }) =>
      queryWords.every((q) => words.some((w) => w.startsWith(q)))
    );
  const peopleFirst = named.some(
    ({ words }) => words.join(' ') === queryWords.join(' ')
  );
  const peopleRow = (
    <PeopleRow
      id="search:people"
      title={t`People`}
      people={named.map(({ person }) => ({
        person: {
          Id: person.Id,
          Name: person.Name,
          PrimaryImageTag: person.ImageTags?.Primary,
        },
      }))}
    />
  );
  const channelItems = channels.isPlaceholderData
    ? []
    : (channels.data?.Items ?? []);
  const iptvChannels = React.useMemo(() => {
    if (!searching) return [];
    const q = query.toLowerCase();
    return iptv.channels
      .filter(
        (ch) =>
          ch.name.toLowerCase().includes(q) ||
          ch.group.toLowerCase().includes(q)
      )
      .slice(0, 20);
  }, [searching, query, iptv.channels]);
  const serverTitles = React.useMemo(
    () => (combine ? (mixed.data?.Items ?? []) : [...movieItems, ...showItems]),
    [combine, mixed.data?.Items, movieItems, showItems]
  );
  // Apple Onda global discovery: find titles not on the server via TMDB/Cinemeta
  // and pack their IDs so clicking them resolves metadata and fetches stream links.
  const discover = useDiscoverSearch(query, serverTitles, searching && !stock);

  const wantMovies = filter === 'all' || filter === 'movies';
  const wantShows = filter === 'all' || filter === 'shows';
  const wantChannels = filter === 'all' || filter === 'channels';

  const filteredServerTitles = React.useMemo(
    () =>
      serverTitles.filter((item) => {
        if (item.Type === 'Movie') return wantMovies;
        if (item.Type === 'Series') return wantShows;
        return filter === 'all';
      }),
    [serverTitles, wantMovies, wantShows, filter]
  );
  const filteredDiscoveries = React.useMemo(
    () =>
      discover.discoveries.filter((hit) =>
        hit.kind === 'series' ? wantShows : wantMovies
      ),
    [discover.discoveries, wantMovies, wantShows]
  );

  // tvOS Onda "Top Result": exact normalized title match promoted above the grid.
  const qNorm = React.useMemo(() => normQuery(query), [query]);
  const topServer = React.useMemo(
    () =>
      qNorm
        ? filteredServerTitles.find((item) => normQuery(item.Name ?? '') === qNorm)
        : undefined,
    [filteredServerTitles, qNorm]
  );
  const topDiscovery = React.useMemo(
    () =>
      !topServer && qNorm
        ? filteredDiscoveries.find((hit) => normQuery(hit.title) === qNorm)
        : undefined,
    [topServer, filteredDiscoveries, qNorm]
  );

  const gridServerTitles = React.useMemo(
    () =>
      topServer
        ? filteredServerTitles.filter((i) => i.Id !== topServer.Id)
        : filteredServerTitles,
    [filteredServerTitles, topServer]
  );
  const gridDiscoveries = React.useMemo(
    () =>
      topDiscovery
        ? filteredDiscoveries.filter((h) => h.packedId !== topDiscovery.packedId)
        : filteredDiscoveries,
    [filteredDiscoveries, topDiscovery]
  );

  const loading =
    (combine ? mixed.isLoading : moviesLoading || showsLoading) ||
    people.isLoading ||
    people.isPlaceholderData ||
    discover.isLoading;
  const found =
    !!filteredServerTitles.length ||
    !!filteredDiscoveries.length ||
    (filter === 'all' &&
      (!!named.length || !!collectionItems.length || !!episodeItems.length)) ||
    (wantChannels && (!!channelItems.length || !!iptvChannels.length));

  return (
    <PageBody>
      <h1 data-ui="page-title" className="text-3xl font-bold">
        <Trans>Search</Trans>
      </h1>
      <div className="flex max-w-xl items-center gap-2">
        {voiceFirst && voice.button}
        <TextInput
          autoFocus={!voiceFirst}
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          value={term}
          onValueChange={setTerm}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            if (!link) choose(term);
            else if (!linkProblem(link)) navigate(to.link(typed));
          }}
          placeholder={
            voice?.hearing ? t`Listening…` : t`Movies, shows, people or a link`
          }
          leftIcon={<BiSearch className="text-xl" />}
          data-ui="search-input"
          fieldClass="flex-1"
        />
        {!voiceFirst && voice?.button}
      </div>
      {link && <LinkRow link={link} text={typed} />}
      {hints.length > 0 && (
        <ul data-ui="search-suggestions" className="-mx-2 max-w-xl">
          {hints.map((hint) => (
            <li
              key={hint.Id}
              data-ui="search-suggestion"
              className="flex rounded-lg transition-colors hover:bg-white/[0.04]"
            >
              <TermButton
                icon={<BiSearch />}
                label={hint.Name ?? ''}
                detail={hint.ProductionYear?.toString()}
                onClick={() => choose(hint.Name ?? '')}
              />
            </li>
          ))}
        </ul>
      )}
      {!typed && history.terms.length > 0 && (
        <section data-ui="search-history" className="max-w-xl space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h2
              data-ui="section-title"
              className="text-sm font-semibold text-[--muted]"
            >
              <Trans>Recent searches</Trans>
            </h2>
            <Button size="sm" intent="gray-link" onClick={history.clear}>
              <Trans>Clear all</Trans>
            </Button>
          </div>
          <ul className="-mx-2">
            {history.terms.map((term) => (
              <li
                key={term}
                data-ui="search-history-item"
                className="flex items-center rounded-lg transition-colors hover:bg-white/[0.04]"
              >
                {/* A TV, with no remove button, holds Select for it. */}
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <TermButton
                      icon={<BiHistory />}
                      label={term}
                      onClick={() => choose(term)}
                    />
                  </ContextMenuTrigger>
                  <ContextMenuContent data-ui="search-history-menu">
                    <ContextMenuItem onClick={() => history.remove(term)}>
                      <BiX />
                      <Trans>Remove</Trans>
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
                {!currentHost().tv && (
                  <IconButton
                    size="sm"
                    intent="gray-basic"
                    className="me-1 flex-none rounded-full"
                    icon={<BiX className="text-lg" />}
                    aria-label={t`Remove ${term}`}
                    onClick={() => history.remove(term)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {searching && (
        <div
          data-ui="search-results"
          className="space-y-8"
          onClickCapture={(e) => {
            if ((e.target as HTMLElement).closest('a')) history.add(query);
          }}
        >
          {/* Onda tvOS filter chips */}
          <div className="flex flex-wrap gap-2">
            {FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={cn(
                  'rounded-full px-4 py-1.5 text-sm font-medium transition-colors',
                  filter === opt.id
                    ? 'bg-white text-black'
                    : 'bg-white/[0.08] text-white/80 hover:bg-white/[0.15]'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <CardPreviewHost>
            {/* Onda tvOS Top Result wide hero card */}
            {topServer && (
              <section className="space-y-3">
                <h2 className="text-lg font-bold">Top Result</h2>
                <button
                  type="button"
                  onClick={() => navigate(itemPath(topServer))}
                  className="flex w-full max-w-xl items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.05] p-3 text-left transition-colors hover:border-white/25 hover:bg-white/[0.09] focus-visible:border-white/60 focus-visible:outline-none"
                >
                  <div className="h-28 w-20 flex-none overflow-hidden rounded-xl bg-white/[0.06]">
                    {cardImages(client, topServer, 'poster', { maxWidth: 200 })[0] && (
                      <img
                        src={cardImages(client, topServer, 'poster', { maxWidth: 200 })[0]}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="truncate text-lg font-bold text-white">
                      {topServer.Name}
                    </p>
                    <p className="text-sm text-[--muted]">
                      {itemSubtitle(topServer)}
                    </p>
                    {topServer.Overview && (
                      <p className="line-clamp-2 text-xs text-white/70">
                        {topServer.Overview}
                      </p>
                    )}
                  </div>
                </button>
              </section>
            )}
            {topDiscovery && (
              <section className="space-y-3">
                <h2 className="text-lg font-bold">Top Result</h2>
                <button
                  type="button"
                  onClick={() => navigate(to.item(topDiscovery.packedId))}
                  className="flex w-full max-w-xl items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.05] p-3 text-left transition-colors hover:border-white/25 hover:bg-white/[0.09] focus-visible:border-white/60 focus-visible:outline-none"
                >
                  <div className="h-28 w-20 flex-none overflow-hidden rounded-xl bg-white/[0.06]">
                    {topDiscovery.posterUrl && (
                      <img
                        src={topDiscovery.posterUrl}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="truncate text-lg font-bold text-white">
                      {topDiscovery.title}
                    </p>
                    <p className="text-sm text-[--muted]">
                      {[
                        topDiscovery.year ? String(topDiscovery.year) : null,
                        topDiscovery.kind === 'series' ? 'Series' : 'Movie',
                        topDiscovery.rating ? `★ ${topDiscovery.rating}` : null,
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </p>
                    {topDiscovery.overview && (
                      <p className="line-clamp-2 text-xs text-white/70">
                        {topDiscovery.overview}
                      </p>
                    )}
                  </div>
                </button>
              </section>
            )}

            {filter === 'all' && peopleFirst && peopleRow}

            {/* Unified Movies & Shows grid (server hits + TMDB/Cinemeta discoveries) */}
            {(wantMovies || wantShows) &&
              (gridServerTitles.length > 0 || gridDiscoveries.length > 0) && (
                <section className="space-y-3">
                  <h2 className="text-lg font-bold">
                    {filter === 'movies'
                      ? 'Movies'
                      : filter === 'shows'
                        ? 'Shows'
                        : 'Movies & Shows'}
                  </h2>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                    {gridServerTitles.map((item) => (
                      <ItemMenu key={item.Id} item={item}>
                        <PosterCard
                          href={href(itemPath(item))}
                          shape="poster"
                          image={(width) =>
                            cardImages(client, item, 'poster', { maxWidth: width })
                          }
                          animated={animatedPosterOf(item)}
                          title={item.Name ?? ''}
                          subtitle={itemSubtitle(item)}
                          itemType={item.Type}
                          watched={item.UserData?.Played}
                          favourite={item.UserData?.IsFavorite}
                          unwatched={item.UserData?.UnplayedItemCount ?? undefined}
                          progress={progressOf(item)}
                        />
                      </ItemMenu>
                    ))}
                    {gridDiscoveries.map((hit) => (
                      <PosterCard
                        key={hit.packedId}
                        href={href(to.item(hit.packedId))}
                        shape="poster"
                        image={() => (hit.posterUrl ? [hit.posterUrl] : [])}
                        title={hit.title}
                        subtitle={[
                          hit.year ? String(hit.year) : null,
                          hit.kind === 'series' ? 'Series' : 'Movie',
                          hit.rating ? `★ ${hit.rating}` : null,
                        ]
                          .filter(Boolean)
                          .join(' • ')}
                        itemType={hit.kind === 'series' ? 'Series' : 'Movie'}
                      />
                    ))}
                  </div>
                </section>
              )}

            {filter === 'all' && !!collectionItems.length && (
              <ResultRow
                id="search:collections"
                title={t`Collections`}
                items={collectionItems}
                loading={false}
                client={client}
              />
            )}
            {filter === 'all' && !!episodeItems.length && (
              <ResultRow
                id="search:episodes"
                title={t`Episodes`}
                items={episodeItems}
                loading={false}
                client={client}
              />
            )}
            {filter === 'all' && !peopleFirst && peopleRow}

            {wantChannels && live && channelItems.length > 0 && (
              <ChannelRow
                items={channelItems}
                loading={channels.isLoading || channels.isPlaceholderData}
              />
            )}
            {wantChannels && iptvChannels.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-lg font-bold">IPTV Channels</h2>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {iptvChannels.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => navigate(to.link(ch.url))}
                      className="flex items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.04] p-3 text-left transition-colors hover:border-white/20 hover:bg-white/[0.08]"
                    >
                      <div className="flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-lg bg-black/40">
                        {ch.logo ? (
                          <img
                            src={logoSrc(ch.logo)}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-contain p-1"
                          />
                        ) : (
                          <BiTv className="text-xl text-white/50" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-white">
                          {ch.name}
                        </p>
                        <p className="truncate text-xs text-[--muted]">
                          {ch.group}
                        </p>
                      </div>
                      <BiPlay className="flex-none text-2xl text-white/50" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </CardPreviewHost>
        </div>
      )}
      {searching && !loading && !found && (
        <p className="text-[--muted]">
          <Trans>Nothing found for “{query}”.</Trans>
        </p>
      )}
    </PageBody>
  );
}

function ChannelRow({
  items,
  loading,
}: {
  items: BaseItemDto[];
  loading: boolean;
}) {
  const schedules = useSchedules([items.slice(0, BATCH).map((c) => c.Id!)]);
  const now = useNow();
  return (
    <MediaRow
      id="search:channels"
      title={t`Channels`}
      shape="wide"
      loading={loading}
    >
      {items.map((channel) => (
        <ChannelCard
          key={channel.Id}
          channel={channel}
          programmes={schedules.get(channel.Id!)}
          now={now}
        />
      ))}
    </MediaRow>
  );
}

/** Plays the link, or says why this device can't, opening the settings where one would let it. */
function LinkRow({ link, text }: { link: PlayLink; text: string }) {
  const problem = linkProblem(link);
  const fix = problem?.inSettings;
  const Icon = fix ? BiCog : BiPlayCircle;
  return (
    <div data-ui="search-link" className="-mx-2 flex max-w-xl">
      <button
        type="button"
        data-focus="own"
        disabled={!!problem && !fix}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-start transition-colors focus-visible:bg-white/10 enabled:hover:bg-white/[0.04] disabled:opacity-60 [[data-tv]_&]:py-3"
        onClick={() => navigate(fix ? to.settings('player') : to.link(text))}
      >
        <Icon className="flex-none text-2xl text-[--muted]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">
            {link.kind === 'file' ? (
              <Trans>Play file</Trans>
            ) : (
              <Trans>Play link</Trans>
            )}
          </span>
          <span
            className={cn(
              'block text-sm text-[--muted]',
              !problem && 'truncate'
            )}
          >
            {problem?.reason ?? link.name}
          </span>
        </span>
      </button>
    </div>
  );
}

/** Offers the suggestions on the on-screen keyboard too, where a remote can reach them while typing. */
function useKeyboardCompletions(names: string[]) {
  const show = currentHost().keyboardCompletions;
  const key = names.join('\n');
  React.useEffect(() => {
    show?.(key ? key.split('\n') : []);
  }, [show, key]);
  React.useEffect(() => () => show?.([]), [show]);
}

const TermButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    icon: React.ReactElement<{ className?: string }>;
    label: string;
    detail?: string;
  }
>(function TermButton({ icon, label, detail, className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-focus="own"
      className={cn(
        'flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-start focus-visible:bg-white/10 [[data-tv]_&]:py-3',
        className
      )}
      {...props}
    >
      {React.cloneElement(icon, {
        className: 'flex-none text-lg text-[--muted]',
      })}
      <span className="truncate">{label}</span>
      {detail && (
        <span className="flex-none text-sm text-[--muted]">{detail}</span>
      )}
    </button>
  );
});

function ResultRow({
  id,
  title,
  items,
  loading,
  client,
}: {
  id: string;
  title: string;
  items: BaseItemDto[];
  loading: boolean;
  client: JellyfinClient;
}) {
  const landscape =
    items.length > 0 &&
    items.filter((i) => cardShape(i) === 'landscape').length > items.length / 2;
  return (
    <MediaRow
      id={id}
      title={title}
      shape={landscape ? 'wide' : 'poster'}
      loading={loading}
    >
      {items.map((item) => (
        <ItemMenu key={item.Id} item={item}>
          <PosterCard
            href={href(itemPath(item))}
            shape={landscape ? 'landscape' : cardShape(item)}
            image={(width) =>
              cardImages(
                client,
                item,
                landscape ? 'landscape' : cardShape(item),
                { maxWidth: width }
              )
            }
            animated={animatedPosterOf(item)}
            title={item.Name ?? ''}
            subtitle={itemSubtitle(item)}
            itemType={item.Type}
            watched={item.UserData?.Played}
            favourite={item.UserData?.IsFavorite}
            unwatched={item.UserData?.UnplayedItemCount ?? undefined}
            progress={progressOf(item)}
          />
        </ItemMenu>
      ))}
    </MediaRow>
  );
}

function DiscoverRow({
  hits,
  loading,
}: {
  hits: DiscoverHit[];
  loading: boolean;
}) {
  return (
    <MediaRow
      id="search:discover"
      title="Discover & Fetch Links"
      shape="poster"
      loading={loading}
    >
      {hits.map((hit) => (
        <PosterCard
          key={hit.packedId}
          href={href(to.item(hit.packedId))}
          shape="poster"
          image={() => (hit.posterUrl ? [hit.posterUrl] : [])}
          title={hit.title}
          subtitle={[
            hit.year ? String(hit.year) : null,
            hit.kind === 'series' ? 'Series' : 'Movie',
            hit.rating ? `★ ${hit.rating}` : null,
          ]
            .filter(Boolean)
            .join(' • ')}
          itemType={hit.kind === 'series' ? 'Series' : 'Movie'}
        />
      ))}
    </MediaRow>
  );
}

function useVoice(
  onHeard: (heard: string) => void,
  onWords: (words: string) => void
) {
  const listen = currentHost().listen;
  const [hearing, setHearing] = React.useState<Hearing | null>(null);
  const listening = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => listening.current?.abort(), []);
  useAction(
    'back',
    () => {
      listening.current?.abort();
    },
    !!hearing
  );
  if (!listen) return null;
  const toggle = () => {
    if (listening.current) return listening.current.abort();
    const current = new AbortController();
    listening.current = current;
    setHearing({ level: 0, text: null });
    listen({
      hearing: (heard) => {
        setHearing(heard);
        if (heard.text) onWords(heard.text);
      },
      signal: current.signal,
    })
      .then((heard) => heard && onHeard(heard))
      .catch((e: Error) => toast(e.message))
      .finally(() => {
        listening.current = null;
        setHearing(null);
      });
  };
  const button = (
    <div className="relative flex-none">
      {hearing && (
        <span
          aria-hidden
          className="absolute inset-0 rounded-full bg-brand-500/40 transition-transform duration-100"
          style={{ transform: `scale(${1 + hearing.level * 0.6})` }}
        />
      )}
      <IconButton
        data-ui="search-voice"
        data-listening={!!hearing || undefined}
        autoFocus={!!currentHost().tv}
        intent={hearing ? 'primary' : 'gray-subtle'}
        className="relative rounded-full"
        icon={<BiMicrophone className="text-xl" />}
        aria-label={hearing ? t`Stop listening` : t`Search by voice`}
        aria-pressed={!!hearing}
        onClick={toggle}
      />
    </div>
  );
  return { hearing, button };
}
