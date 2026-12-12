import React from 'react';

export interface IptvChannel {
  id: string;
  name: string;
  url: string;
  logo?: string;
  group: string;
  playlistId: string;
}

export interface IptvPlaylist {
  id: string;
  name: string;
  kind: 'm3u' | 'xtream';
  url: string;
  username?: string;
  password?: string;
  channelCount: number;
  updatedAt: number;
}

const PLAYLISTS_KEY = 'onda-iptv-playlists-v1';
const CHANNELS_KEY = 'onda-iptv-channels-v1';
const FAVS_KEY = 'onda-iptv-favs-v1';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors on huge playlists
  }
}

export function parseM3u(text: string, playlistId: string): IptvChannel[] {
  const lines = text.split(/\r?\n/);
  const channels: IptvChannel[] = [];
  let pending: { name: string; logo?: string; group: string } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const commaIdx = line.lastIndexOf(',');
      const name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Channel';
      pending = {
        name: name || 'Channel',
        logo: logoMatch?.[1] || undefined,
        group: groupMatch?.[1]?.trim() || 'General',
      };
    } else if (!line.startsWith('#') && pending) {
      channels.push({
        id: `${playlistId}:${channels.length}`,
        name: pending.name,
        url: line,
        logo: pending.logo,
        group: pending.group,
        playlistId,
      });
      pending = null;
    }
  }
  return channels;
}

async function fetchXtreamChannels(
  baseUrl: string,
  username: string,
  password: string,
  playlistId: string
): Promise<IptvChannel[]> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const auth = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const [catsRes, streamsRes] = await Promise.all([
    fetch(`${cleanBase}/player_api.php?${auth}&action=get_live_categories`),
    fetch(`${cleanBase}/player_api.php?${auth}&action=get_live_streams`),
  ]);
  if (!streamsRes.ok) {
    throw new Error(`Xtream server returned HTTP ${streamsRes.status}`);
  }
  const catMap = new Map<string, string>();
  if (catsRes.ok) {
    const cats = (await catsRes.json()) as Array<{
      category_id?: string | number;
      category_name?: string;
    }>;
    for (const c of cats) {
      if (c.category_id != null && c.category_name) {
        catMap.set(String(c.category_id), c.category_name);
      }
    }
  }
  const streams = (await streamsRes.json()) as Array<{
    stream_id?: string | number;
    name?: string;
    stream_icon?: string;
    category_id?: string | number;
  }>;
  return streams
    .filter((s) => s.stream_id != null)
    .map((s) => ({
      id: `${playlistId}:${s.stream_id}`,
      name: s.name?.trim() || `Channel ${s.stream_id}`,
      url: `${cleanBase}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${s.stream_id}.ts`,
      logo: s.stream_icon || undefined,
      group: catMap.get(String(s.category_id ?? '')) || 'General',
      playlistId,
    }));
}

export function useIptvStore() {
  const [playlists, setPlaylists] = React.useState<IptvPlaylist[]>(() =>
    readJson<IptvPlaylist[]>(PLAYLISTS_KEY, [])
  );
  const [channels, setChannels] = React.useState<IptvChannel[]>(() =>
    readJson<IptvChannel[]>(CHANNELS_KEY, [])
  );
  const [favs, setFavs] = React.useState<string[]>(() =>
    readJson<string[]>(FAVS_KEY, [])
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const saveAll = (nextPlaylists: IptvPlaylist[], nextChannels: IptvChannel[]) => {
    setPlaylists(nextPlaylists);
    setChannels(nextChannels);
    writeJson(PLAYLISTS_KEY, nextPlaylists);
    writeJson(CHANNELS_KEY, nextChannels);
  };

  const addM3u = async (name: string, url: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url.trim());
      if (!res.ok) throw new Error(`Failed to fetch playlist (HTTP ${res.status})`);
      const text = await res.text();
      const id = `m3u-${Date.now()}`;
      const parsed = parseM3u(text, id);
      if (parsed.length === 0) {
        throw new Error('No channels found in this M3U playlist.');
      }
      const nextPlaylist: IptvPlaylist = {
        id,
        name: name.trim() || 'M3U Playlist',
        kind: 'm3u',
        url: url.trim(),
        channelCount: parsed.length,
        updatedAt: Date.now(),
      };
      saveAll([...playlists, nextPlaylist], [...channels, ...parsed]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load playlist');
      throw e;
    } finally {
      setBusy(false);
    }
  };

  const addXtream = async (
    name: string,
    serverUrl: string,
    username: string,
    password: string
  ) => {
    setBusy(true);
    setError(null);
    try {
      const id = `xt-${Date.now()}`;
      const parsed = await fetchXtreamChannels(
        serverUrl.trim(),
        username.trim(),
        password.trim(),
        id
      );
      if (parsed.length === 0) {
        throw new Error('No live channels found on this Xtream server.');
      }
      const nextPlaylist: IptvPlaylist = {
        id,
        name: name.trim() || 'Xtream IPTV',
        kind: 'xtream',
        url: serverUrl.trim(),
        username: username.trim(),
        password: password.trim(),
        channelCount: parsed.length,
        updatedAt: Date.now(),
      };
      saveAll([...playlists, nextPlaylist], [...channels, ...parsed]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to connect to Xtream');
      throw e;
    } finally {
      setBusy(false);
    }
  };

  const removePlaylist = (playlistId: string) => {
    saveAll(
      playlists.filter((p) => p.id !== playlistId),
      channels.filter((c) => c.playlistId !== playlistId)
    );
  };

  const toggleFav = (channelId: string) => {
    setFavs((prev) => {
      const next = prev.includes(channelId)
        ? prev.filter((id) => id !== channelId)
        : [channelId, ...prev];
      writeJson(FAVS_KEY, next);
      return next;
    });
  };

  return {
    playlists,
    channels,
    favs,
    busy,
    error,
    addM3u,
    addXtream,
    removePlaylist,
    toggleFav,
  };
}
