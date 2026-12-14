import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import {
  BiHeart,
  BiPlay,
  BiPlus,
  BiRefresh,
  BiSearch,
  BiSolidHeart,
  BiTrash,
  BiTv,
  BiX,
} from 'react-icons/bi';
import { Button, IconButton } from '@aiostreams/ui/button';
import { TextInput } from '@aiostreams/ui/text-input';
import { cn } from '@aiostreams/ui/core/styling';
import { toast } from 'sonner';
import { PageBody, PageHeader } from '@/components/shell/page';
import { playIptv } from '@/features/live-tv/iptv-live';
import {
  EPG_REFRESH_CHOICES,
  logoSrc,
  useIptvStore,
  type IptvChannel,
} from '@/features/live-tv/iptv-store';

const ALL = '__all__';
const FAVOURITES = '__favs__';

export function IptvPanel({
  onBackToServer,
  onBack,
}: {
  onBackToServer?: () => void;
  /** Back to the playlists' guide. */
  onBack?: () => void;
}) {
  const store = useIptvStore();
  const [selectedGroup, setSelectedGroup] = React.useState<string>(ALL);
  const [search, setSearch] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const [mode, setMode] = React.useState<'m3u' | 'xtream'>('m3u');
  const [name, setName] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [epgUrl, setEpgUrl] = React.useState('');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const favSet = React.useMemo(() => new Set(store.favs), [store.favs]);

  const groups = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of store.channels) {
      counts.set(ch.group, (counts.get(ch.group) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([g, count]) => ({ id: g, name: g, count }));
  }, [store.channels]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return store.channels
      .filter((ch) => {
        if (selectedGroup === FAVOURITES && !favSet.has(ch.id)) return false;
        if (
          selectedGroup !== ALL &&
          selectedGroup !== FAVOURITES &&
          ch.group !== selectedGroup
        ) {
          return false;
        }
        if (q && !ch.name.toLowerCase().includes(q) && !ch.group.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .slice(0, 300);
  }, [store.channels, selectedGroup, favSet, search]);

  const playChannel = (channel: IptvChannel) => {
    playIptv(channel.url, channel.name);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (mode === 'm3u') {
        if (!url.trim()) return;
        await store.addM3u(name, url, epgUrl);
      } else {
        if (!url.trim() || !username.trim() || !password.trim()) return;
        await store.addXtream(name, url, username, password, epgUrl);
      }
      toast.success('Playlist added');
      setName('');
      setUrl('');
      setEpgUrl('');
      setUsername('');
      setPassword('');
      setAdding(false);
    } catch {
      toast.error('Could not load playlist');
    }
  };

  return (
    <PageBody>
      <PageHeader
        title="Live TV"
        actions={
          <div className="flex items-center gap-2">
            {onBack && (
              <Button size="sm" intent="white" rounded onClick={onBack}>
                Guide
              </Button>
            )}
            {onBackToServer && (
              <Button
                size="sm"
                intent="gray-subtle"
                rounded
                onClick={onBackToServer}
              >
                Server TV
              </Button>
            )}
            {store.playlists.some((p) => p.epgUrl) && (
              <Button
                size="sm"
                intent="gray-subtle"
                rounded
                loading={store.epgBusy}
                leftIcon={<BiRefresh className="text-lg" />}
                onClick={() => void store.refreshEpg()}
              >
                Refresh EPG
              </Button>
            )}
            <Button
              size="sm"
              intent="primary"
              rounded
              leftIcon={adding ? <BiX className="text-lg" /> : <BiPlus className="text-lg" />}
              onClick={() => setAdding((v) => !v)}
            >
              {adding ? 'Close' : 'Add Playlist'}
            </Button>
          </div>
        }
      />

      {adding && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="max-w-2xl space-y-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5"
        >
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              rounded
              intent={mode === 'm3u' ? 'white' : 'gray-subtle'}
              onClick={() => setMode('m3u')}
            >
              M3U / M3U8 URL
            </Button>
            <Button
              type="button"
              size="sm"
              rounded
              intent={mode === 'xtream' ? 'white' : 'gray-subtle'}
              onClick={() => setMode('xtream')}
            >
              Xtream Codes
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput
              placeholder="Playlist name (optional)"
              value={name}
              onValueChange={setName}
            />
            <TextInput
              placeholder={
                mode === 'm3u'
                  ? 'https://example.com/playlist.m3u8'
                  : 'http://server.example.com:8080'
              }
              value={url}
              onValueChange={setUrl}
              required
            />
            {mode === 'xtream' && (
              <>
                <TextInput
                  placeholder="Username"
                  value={username}
                  onValueChange={setUsername}
                  required
                />
                <TextInput
                  type="password"
                  placeholder="Password"
                  value={password}
                  onValueChange={setPassword}
                  required
                />
              </>
            )}
            <TextInput
              placeholder={
                mode === 'xtream'
                  ? 'EPG XMLTV URL (optional — auto-detected from Xtream)'
                  : 'EPG XMLTV URL (.xml / .xml.gz — optional)'
              }
              value={epgUrl}
              onValueChange={setEpgUrl}
              fieldClass="sm:col-span-2"
            />
          </div>

          {store.error && (
            <p className="text-sm text-red-400">{store.error}</p>
          )}

          <div className="flex items-center justify-between gap-3">
            <Button
              type="submit"
              size="sm"
              intent="primary"
              rounded
              loading={store.busy}
            >
              Save & Load Channels
            </Button>
            {store.playlists.length > 0 && (
              <span className="text-xs text-[--muted]">
                {store.playlists.length} playlist{store.playlists.length === 1 ? '' : 's'} saved
              </span>
            )}
          </div>

          {store.playlists.length > 0 && (
            <div className="space-y-2 border-t border-white/10 pt-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-[--muted]">
                Saved Playlists
              </p>
              {store.playlists.map((pl) => (
                <div
                  key={pl.id}
                  className="flex items-center justify-between rounded-xl bg-white/[0.03] px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium">{pl.name}</p>
                    <p className="truncate text-xs text-[--muted]">
                      {pl.kind.toUpperCase()} • {pl.channelCount} channels
                    </p>
                  </div>
                  <IconButton
                    size="sm"
                    intent="gray-basic"
                    icon={<BiTrash />}
                    aria-label={`Remove ${pl.name}`}
                    onClick={() => store.removePlaylist(pl.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </form>
      )}

      {store.playlists.some((p) => p.epgUrl) && (
        <GuideRefresh
          hours={store.epgRefreshHours}
          fetchedAt={store.epgFetchedAt}
          onChange={store.setEpgRefreshHours}
        />
      )}

      {store.channels.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-16 text-center">
          <BiTv className="mb-3 text-4xl text-[--brand]" />
          <h2 className="text-lg font-semibold">No Live TV channels yet</h2>
          <p className="mt-1 max-w-md text-sm text-[--muted]">
            Add an M3U playlist or Xtream Codes server here, or configure a Live
            TV addon on your AIOStreams server.
          </p>
          {!adding && (
            <Button
              className="mt-5"
              intent="primary"
              rounded
              leftIcon={<BiPlus className="text-lg" />}
              onClick={() => setAdding(true)}
            >
              Add M3U or Xtream Playlist
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <TextInput
              type="search"
              placeholder="Filter channels or categories…"
              value={search}
              onValueChange={setSearch}
              leftIcon={<BiSearch className="text-lg" />}
              fieldClass="w-full sm:max-w-sm"
            />
            <span className="text-xs text-[--muted]">
              {filtered.length} channel{filtered.length === 1 ? '' : 's'}
            </span>
          </div>

          {/* All categories in a smooth scrollable pill bar */}
          <div className="flex gap-2 overflow-x-auto pb-2 [scrollbar-width:thin]">
            <button
              type="button"
              onClick={() => setSelectedGroup(ALL)}
              className={cn(
                'flex-none rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
                selectedGroup === ALL
                  ? 'bg-white text-black'
                  : 'bg-white/[0.07] text-white/80 hover:bg-white/[0.14]'
              )}
            >
              All ({store.channels.length})
            </button>
            {store.favs.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedGroup(FAVOURITES)}
                className={cn(
                  'flex-none rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
                  selectedGroup === FAVOURITES
                    ? 'bg-white text-black'
                    : 'bg-white/[0.07] text-white/80 hover:bg-white/[0.14]'
                )}
              >
                Favourites ({store.favs.length})
              </button>
            )}
            {groups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroup(g.id)}
                className={cn(
                  'flex-none rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
                  selectedGroup === g.id
                    ? 'bg-white text-black'
                    : 'bg-white/[0.07] text-white/80 hover:bg-white/[0.14]'
                )}
              >
                {g.name} ({g.count})
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((ch) => {
              const isFav = favSet.has(ch.id);
              const prog = store.currentProgramme(ch, nowMs);
              const pct =
                prog && prog.endMs > prog.startMs
                  ? Math.min(
                      100,
                      Math.max(
                        0,
                        ((nowMs - prog.startMs) /
                          (prog.endMs - prog.startMs)) *
                          100
                      )
                    )
                  : null;
              return (
                <div
                  key={ch.id}
                  className="group flex items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.04] p-3 transition-colors hover:border-white/20 hover:bg-white/[0.08]"
                >
                  <button
                    type="button"
                    onClick={() => playChannel(ch)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <div className="flex h-11 w-11 flex-none items-center justify-center overflow-hidden rounded-lg bg-black/40">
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
                        {prog ? prog.title : ch.group}
                      </p>
                      {pct !== null && (
                        <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-[--brand]"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </div>
                    <BiPlay className="flex-none text-2xl text-white/40 transition-colors group-hover:text-white" />
                  </button>
                  <IconButton
                    size="sm"
                    intent="gray-basic"
                    className="flex-none rounded-full"
                    icon={
                      isFav ? (
                        <BiSolidHeart className="text-red-400" />
                      ) : (
                        <BiHeart />
                      )
                    }
                    aria-label={isFav ? 'Remove favourite' : 'Add favourite'}
                    onClick={() => store.toggleFav(ch.id)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </PageBody>
  );
}

/** How often the guide is fetched again on its own, and when it last was. */
function GuideRefresh({
  hours,
  fetchedAt,
  onChange,
}: {
  hours: number;
  fetchedAt: number;
  onChange(hours: number): void;
}) {
  const label = (choice: number) =>
    choice === 0
      ? t`Off`
      : choice === 24
        ? t`Every day`
        : t`Every ${choice} hours`;
  const when = fetchedAt
    ? new Date(fetchedAt).toLocaleString(undefined, {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;
  return (
    <section
      data-ui="iptv-guide-refresh"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">
          <Trans>Refresh the guide</Trans>
        </p>
        <p className="text-xs text-[--muted]">
          {when ? (
            <Trans>Last refreshed {when}</Trans>
          ) : (
            <Trans>Not loaded yet</Trans>
          )}
        </p>
      </div>
      <div role="radiogroup" aria-label={t`Refresh the guide`} className="flex flex-wrap gap-2">
        {EPG_REFRESH_CHOICES.map((choice) => (
          <Button
            key={choice}
            size="sm"
            rounded
            role="radio"
            aria-checked={hours === choice}
            intent={hours === choice ? 'white' : 'gray-subtle'}
            onClick={() => onChange(choice)}
          >
            {label(choice)}
          </Button>
        ))}
      </div>
    </section>
  );
}
