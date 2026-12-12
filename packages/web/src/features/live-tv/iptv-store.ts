import React from 'react';
import { appBridge } from '@/lib/hosts/shell/bridge';

export interface IptvChannel {
  id: string;
  name: string;
  url: string;
  logo?: string;
  tvgId?: string;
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
  epgUrl?: string;
  channelCount: number;
  updatedAt: number;
}

export interface EpgProgramme {
  title: string;
  startMs: number;
  endMs: number;
}

const PLAYLISTS_KEY = 'onda-iptv-playlists-v1';
const CHANNELS_KEY = 'onda-iptv-channels-v1';
const FAVS_KEY = 'onda-iptv-favs-v1';
const EPG_KEY = 'onda-iptv-epg-v1';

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

/**
 * Fetches text via the Android native bridge when inside the Android app
 * (bypassing WebView CORS & HTTP mixed-content blocks and auto-decompressing .gz),
 * falling back to browser `fetch` elsewhere.
 */
export async function fetchIptvText(url: string): Promise<string> {
  const bridge = appBridge();
  if (bridge && bridge.platform === 'android') {
    const id = `onda-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        unsub();
        reject(new Error('Request timed out while loading URL'));
      }, 60_000);
      const unsub = bridge.subscribe((raw) => {
        const msg = raw as unknown as {
          type?: string;
          id?: string;
          ok?: boolean;
          status?: number;
          text?: string;
          error?: string;
        };
        if (msg.type !== 'onda-fetch-result' || msg.id !== id) return;
        window.clearTimeout(timer);
        unsub();
        if (msg.ok) {
          resolve(msg.text ?? '');
        } else {
          reject(
            new Error(msg.error || `Server returned HTTP ${msg.status ?? 0}`)
          );
        }
      });
      bridge.send({ type: 'onda-fetch', id, url } as never);
    });
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch URL (HTTP ${res.status})`);
  return res.text();
}

export function parseM3u(text: string, playlistId: string): IptvChannel[] {
  const lines = text.split(/\r?\n/);
  const channels: IptvChannel[] = [];
  let pending: {
    name: string;
    logo?: string;
    tvgId?: string;
    group: string;
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const idMatch = line.match(/tvg-id="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const commaIdx = line.lastIndexOf(',');
      const name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Channel';
      pending = {
        name: name || 'Channel',
        logo: logoMatch?.[1] || undefined,
        tvgId: idMatch?.[1]?.trim() || undefined,
        group: groupMatch?.[1]?.trim() || 'General',
      };
    } else if (!line.startsWith('#') && pending) {
      channels.push({
        id: `${playlistId}:${channels.length}`,
        name: pending.name,
        url: line,
        logo: pending.logo,
        tvgId: pending.tvgId,
        group: pending.group,
        playlistId,
      });
      pending = null;
    }
  }
  return channels;
}

/** Parses XMLTV timestamp (`YYYYMMDDHHMMSS +0000` or `YYYYMMDDHHMMSS`). */
function parseXmltvTime(raw: string): number {
  const m = raw
    .trim()
    .match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-]\d{2})(\d{2}))?/);
  if (!m) return 0;
  const [, y, mo, d, h, mi, s, tzH, tzM] = m;
  const utc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s)
  );
  if (!tzH) return utc;
  const sign = tzH.startsWith('-') ? -1 : 1;
  const offsetMs =
    sign * (Math.abs(Number(tzH)) * 60 + Number(tzM || '0')) * 60_000;
  return utc - offsetMs;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

/**
 * Fast streaming regex parser for XMLTV EPG feeds. Extracts programmes airing
 * now or within the next 6 hours for the channels in `wantedIds` (or all
 * channels if `wantedIds` is empty), avoiding DOMParser OOM on huge XML files.
 */
export function parseXmltv(
  xml: string,
  wantedIds: ReadonlySet<string>
): Record<string, EpgProgramme[]> {
  const now = Date.now();
  const horizon = now + 6 * 3600_000;
  const out: Record<string, EpgProgramme[]> = {};
  const re =
    /<programme\b[^>]*start="([^"]+)"[^>]*stop="([^"]+)"[^>]*channel="([^"]+)"[^>]*>([\s\S]*?)<\/programme>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const channelKey = decodeXmlEntities(match[3]).trim().toLowerCase();
    if (wantedIds.size > 0 && !wantedIds.has(channelKey)) continue;
    const startMs = parseXmltvTime(match[1]);
    const endMs = parseXmltvTime(match[2]);
    if (!startMs || !endMs || endMs < now || startMs > horizon) continue;
    const titleMatch = match[4].match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleMatch) continue;
    const title = decodeXmlEntities(titleMatch[1].trim());
    if (!title) continue;
    const list = (out[channelKey] ??= []);
    if (list.length < 4) {
      list.push({ title, startMs, endMs });
    }
  }
  for (const list of Object.values(out)) {
    list.sort((a, b) => a.startMs - b.startMs);
  }
  return out;
}

async function fetchXtreamChannels(
  baseUrl: string,
  username: string,
  password: string,
  playlistId: string
): Promise<IptvChannel[]> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const auth = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const [catsText, streamsText] = await Promise.all([
    fetchIptvText(
      `${cleanBase}/player_api.php?${auth}&action=get_live_categories`
    ).catch(() => '[]'),
    fetchIptvText(
      `${cleanBase}/player_api.php?${auth}&action=get_live_streams`
    ),
  ]);
  const catMap = new Map<string, string>();
  try {
    const cats = JSON.parse(catsText) as Array<{
      category_id?: string | number;
      category_name?: string;
    }>;
    for (const c of cats) {
      if (c.category_id != null && c.category_name) {
        catMap.set(String(c.category_id), c.category_name);
      }
    }
  } catch {
    // Ignore malformed category JSON
  }
  const streams = JSON.parse(streamsText) as Array<{
    stream_id?: string | number;
    name?: string;
    stream_icon?: string;
    epg_channel_id?: string;
    category_id?: string | number;
  }>;
  return streams
    .filter((s) => s.stream_id != null)
    .map((s) => ({
      id: `${playlistId}:${s.stream_id}`,
      name: s.name?.trim() || `Channel ${s.stream_id}`,
      url: `${cleanBase}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${s.stream_id}.ts`,
      logo: s.stream_icon || undefined,
      tvgId: s.epg_channel_id?.trim() || undefined,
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
  const [epg, setEpg] = React.useState<Record<string, EpgProgramme[]>>(() =>
    readJson<Record<string, EpgProgramme[]>>(EPG_KEY, {})
  );
  const [busy, setBusy] = React.useState(false);
  const [epgBusy, setEpgBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const saveAll = (
    nextPlaylists: IptvPlaylist[],
    nextChannels: IptvChannel[]
  ) => {
    setPlaylists(nextPlaylists);
    setChannels(nextChannels);
    writeJson(PLAYLISTS_KEY, nextPlaylists);
    writeJson(CHANNELS_KEY, nextChannels);
  };

  const refreshEpgFor = React.useCallback(
    async (targetPlaylists: IptvPlaylist[], targetChannels: IptvChannel[]) => {
      const urls = targetPlaylists
        .map((p) => p.epgUrl?.trim())
        .filter((u): u is string => !!u);
      if (!urls.length) return;
      setEpgBusy(true);
      try {
        const wanted = new Set<string>();
        for (const ch of targetChannels) {
          if (ch.tvgId) wanted.add(ch.tvgId.toLowerCase());
          wanted.add(ch.name.toLowerCase());
        }
        const merged: Record<string, EpgProgramme[]> = {};
        for (const u of urls) {
          try {
            const xml = await fetchIptvText(u);
            Object.assign(merged, parseXmltv(xml, wanted));
          } catch {
            // Keep loading remaining EPG feeds
          }
        }
        setEpg(merged);
        writeJson(EPG_KEY, merged);
      } finally {
        setEpgBusy(false);
      }
    },
    []
  );

  const addM3u = async (name: string, url: string, epgUrl?: string) => {
    setBusy(true);
    setError(null);
    try {
      const text = await fetchIptvText(url.trim());
      const id = `m3u-${Date.now()}`;
      const parsed = parseM3u(text, id);
      if (parsed.length === 0) {
        throw new Error('No channels found in this M3U playlist.');
      }
      // Also pick up x-tvg-url / url-tvg from #EXTM3U header if user didn't pass one
      const headerEpg = text
        .slice(0, 1024)
        .match(/(?:x-tvg-url|url-tvg)="([^"]+)"/i)?.[1];
      const resolvedEpg = epgUrl?.trim() || headerEpg || undefined;
      const nextPlaylist: IptvPlaylist = {
        id,
        name: name.trim() || 'M3U Playlist',
        kind: 'm3u',
        url: url.trim(),
        epgUrl: resolvedEpg,
        channelCount: parsed.length,
        updatedAt: Date.now(),
      };
      const nextPlaylists = [...playlists, nextPlaylist];
      const nextChannels = [...channels, ...parsed];
      saveAll(nextPlaylists, nextChannels);
      if (resolvedEpg) {
        void refreshEpgFor(nextPlaylists, nextChannels);
      }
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
    password: string,
    epgUrl?: string
  ) => {
    setBusy(true);
    setError(null);
    try {
      const id = `xt-${Date.now()}`;
      const cleanBase = serverUrl.trim().replace(/\/+$/, '');
      const parsed = await fetchXtreamChannels(
        cleanBase,
        username.trim(),
        password.trim(),
        id
      );
      if (parsed.length === 0) {
        throw new Error('No live channels found on this Xtream server.');
      }
      const resolvedEpg =
        epgUrl?.trim() ||
        `${cleanBase}/xmltv.php?username=${encodeURIComponent(username.trim())}&password=${encodeURIComponent(password.trim())}`;
      const nextPlaylist: IptvPlaylist = {
        id,
        name: name.trim() || 'Xtream IPTV',
        kind: 'xtream',
        url: cleanBase,
        username: username.trim(),
        password: password.trim(),
        epgUrl: resolvedEpg,
        channelCount: parsed.length,
        updatedAt: Date.now(),
      };
      const nextPlaylists = [...playlists, nextPlaylist];
      const nextChannels = [...channels, ...parsed];
      saveAll(nextPlaylists, nextChannels);
      void refreshEpgFor(nextPlaylists, nextChannels);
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

  const currentProgramme = React.useCallback(
    (ch: IptvChannel, nowMs: number): EpgProgramme | undefined => {
      const list =
        (ch.tvgId && epg[ch.tvgId.toLowerCase()]) ||
        epg[ch.name.toLowerCase()];
      if (!list?.length) return undefined;
      return list.find((p) => p.startMs <= nowMs && nowMs < p.endMs);
    },
    [epg]
  );

  return {
    playlists,
    channels,
    favs,
    epg,
    busy,
    epgBusy,
    error,
    addM3u,
    addXtream,
    removePlaylist,
    toggleFav,
    refreshEpg: () => refreshEpgFor(playlists, channels),
    currentProgramme,
  };
}
