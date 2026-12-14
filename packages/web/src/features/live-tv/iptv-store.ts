import React from 'react';
import { appBridge } from '@/lib/hosts/shell/bridge';
import { fileStore } from '@/lib/file-store';
import { createLive, useLive } from '@/lib/live-value';

export interface IptvChannel {
  id: string;
  name: string;
  url: string;
  logo?: string;
  tvgId?: string;
  group: string;
  playlistId: string;
  /** The playlist's own number for it (`tvg-chno`), where it gives one. */
  number?: number;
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
  /** The episode's own title, where the guide gives one. */
  sub?: string;
  /** The start of the description: enough for the details above the guide. */
  desc?: string;
}

/** A guide's programmes by channel key (`tvg-id`, else the name, lowercased), each list by start. */
export type Epg = Record<string, EpgProgramme[]>;

interface IptvState {
  /** Channels and guide come from IndexedDB, after the first draw. */
  loaded: boolean;
  playlists: IptvPlaylist[];
  channels: IptvChannel[];
  favs: string[];
  epg: Epg;
  /** When the guide was last fetched, epoch millis; 0 for never. */
  epgFetchedAt: number;
  /** How often the guide is fetched again on its own, in hours; 0 for only by hand. */
  epgRefreshHours: number;
  busy: boolean;
  epgBusy: boolean;
  error: string | null;
  /** Why the last guide fetch left some feed out; null when every feed loaded. */
  epgError: string | null;
}

const PLAYLISTS_KEY = 'onda-iptv-playlists-v1';
const FAVS_KEY = 'onda-iptv-favs-v1';
const EPG_REFRESH_KEY = 'onda-iptv-epg-refresh-v1';
/** Where channels and the guide were kept before IndexedDB, which a big playlist overflowed. */
const LEGACY_CHANNELS_KEY = 'onda-iptv-channels-v1';
const LEGACY_EPG_KEY = 'onda-iptv-epg-v1';

const DAY_MS = 86_400_000;
/** The guide keeps the day before today, for what just aired, and this many ahead. */
const EPG_DAYS_AHEAD = 4;
/** The choices for fetching the guide again on its own, in hours; 0 is never. */
export const EPG_REFRESH_CHOICES = [0, 6, 12, 24] as const;
const EPG_REFRESH_DEFAULT = 12;
const HOUR_MS = 3_600_000;
/** How often the app looks whether the guide is due, while it runs. */
const EPG_CHECK_MS = 15 * 60_000;
/** A guide that failed waits this long before it is tried again on its own. */
const EPG_RETRY_MS = HOUR_MS;
const DESCRIPTION_MAX = 320;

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
    // A full store keeps what it had.
  }
}

interface Kept {
  name: 'channels' | 'epg';
  value: unknown;
  at?: number;
}

const kept = fileStore<Kept>('onda-iptv', 'data');

const state = createLive<IptvState>({
  loaded: false,
  playlists: readJson<IptvPlaylist[]>(PLAYLISTS_KEY, []),
  channels: [],
  favs: readJson<string[]>(FAVS_KEY, []),
  epg: {},
  epgFetchedAt: 0,
  epgRefreshHours: readJson<number>(EPG_REFRESH_KEY, EPG_REFRESH_DEFAULT),
  busy: false,
  epgBusy: false,
  error: null,
  epgError: null,
});

const update = (patch: Partial<IptvState>) =>
  state.set({ ...state.get(), ...patch });

let loading: Promise<void> | null = null;

/** Reads channels and the guide from IndexedDB once, moving any from localStorage. */
export function loadIptv(): Promise<void> {
  return (loading ??= (async () => {
    let channels: IptvChannel[] = [];
    let epg: Epg = {};
    let epgFetchedAt = 0;
    try {
      for (const record of await kept.all()) {
        if (record.name === 'channels') channels = record.value as IptvChannel[];
        if (record.name === 'epg' || record.name.startsWith(EPG_PART)) {
          Object.assign(epg, record.value as Epg);
          epgFetchedAt = record.at ?? 0;
        }
      }
    } catch {
      // No IndexedDB: the playlists are fetched again.
    }
    const legacy = readJson<IptvChannel[]>(LEGACY_CHANNELS_KEY, []);
    if (!channels.length && legacy.length) {
      channels = legacy;
      void saveChannels(channels);
    }
    try {
      localStorage.removeItem(LEGACY_CHANNELS_KEY);
      localStorage.removeItem(LEGACY_EPG_KEY);
    } catch {
      // Blocked site data: nothing was kept there either.
    }
    update({ loaded: true, channels, epg: trimEpg(epg), epgFetchedAt });
    scheduleEpgRefresh();
  })());
}

let epgTimer: number | undefined;
let epgTriedAt = 0;

/** Looks every so often, and as the app comes back, whether the guide is due. */
function scheduleEpgRefresh() {
  if (typeof window === 'undefined') return;
  window.clearInterval(epgTimer);
  epgTimer = undefined;
  if (!state.get().epgRefreshHours) return;
  epgTimer = window.setInterval(() => void refreshEpgIfStale(), EPG_CHECK_MS);
}

if (typeof document !== 'undefined') {
  // Timers sleep with the app; coming back is when a guide falls due.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.get().loaded)
      void refreshEpgIfStale();
  });
}

/** How often the guide is fetched again on its own, in hours; 0 for only by hand. */
export function setEpgRefreshHours(hours: number): void {
  writeJson(EPG_REFRESH_KEY, hours);
  update({ epgRefreshHours: hours });
  scheduleEpgRefresh();
  void refreshEpgIfStale();
}

async function saveChannels(channels: IptvChannel[]) {
  try {
    await kept.change((store) => store.put({ name: 'channels', value: channels }));
  } catch {
    // Kept in memory for this session.
  }
}

/** The guide is kept in parts: a provider's is too big to store, or read back, as one value. */
const EPG_PART = 'epg:';
const EPG_PART_CHANNELS = 300;

async function saveEpg(epg: Epg, at: number) {
  const keys = Object.keys(epg);
  try {
    await kept.change((store) => {
      // The last guide's parts, and the single record kept before parts.
      store.delete(IDBKeyRange.bound('epg', 'epg\uffff'));
      for (let i = 0; i < keys.length; i += EPG_PART_CHANNELS) {
        const value: Epg = {};
        for (const key of keys.slice(i, i + EPG_PART_CHANNELS)) value[key] = epg[key];
        store.put({ name: `${EPG_PART}${i / EPG_PART_CHANNELS}`, value, at });
      }
    });
  } catch {
    // Kept in memory for this session.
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
      }, 120_000);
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

const attribute = (attrs: string, name: string): string | undefined =>
  new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(attrs)?.[1];

export function parseM3u(text: string, playlistId: string): IptvChannel[] {
  const lines = text.split(/\r?\n/);
  const channels: IptvChannel[] = [];
  let pending: Omit<IptvChannel, 'id' | 'url' | 'playlistId'> | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Channel';
      const number = Number(attribute(line, 'tvg-chno'));
      pending = {
        name: name || 'Channel',
        logo: attribute(line, 'tvg-logo') || undefined,
        tvgId: attribute(line, 'tvg-id')?.trim() || undefined,
        group: attribute(line, 'group-title')?.trim() || 'General',
        number: Number.isFinite(number) && number > 0 ? number : undefined,
      };
    } else if (!line.startsWith('#') && pending) {
      channels.push({
        id: `${playlistId}:${channels.length}`,
        url: line,
        playlistId,
        ...pending,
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
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

const element = (body: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(body);
  return m ? decodeXmlEntities(m[1].trim()) : undefined;
};

/** The guide's stretch: from the start of yesterday to a few days ahead. */
function epgWindow(now = Date.now()): { from: number; to: number } {
  const today = new Date(now).setHours(0, 0, 0, 0);
  return { from: today - DAY_MS, to: today + (EPG_DAYS_AHEAD + 1) * DAY_MS };
}

/**
 * A streaming regex parser for XMLTV, which DOMParser runs out of memory on
 * with a big feed: the programmes of `wantedIds`'s channels (every channel's
 * when empty) within the guide's few days, attributes in any order.
 */
export function parseXmltv(xml: string, wantedIds: ReadonlySet<string>): Epg {
  const { from, to } = epgWindow();
  const out: Epg = {};
  const re = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const attrs = match[1];
    const channel = attribute(attrs, 'channel');
    if (!channel) continue;
    const key = decodeXmlEntities(channel).trim().toLowerCase();
    if (wantedIds.size > 0 && !wantedIds.has(key)) continue;
    const startMs = parseXmltvTime(attribute(attrs, 'start') ?? '');
    const endMs = parseXmltvTime(attribute(attrs, 'stop') ?? '');
    if (!startMs || !endMs || endMs <= startMs || endMs < from || startMs > to)
      continue;
    const title = element(match[2], 'title');
    if (!title) continue;
    const sub = element(match[2], 'sub-title');
    const desc = element(match[2], 'desc')?.slice(0, DESCRIPTION_MAX);
    (out[key] ??= []).push({
      title,
      startMs,
      endMs,
      ...(sub && { sub }),
      ...(desc && { desc }),
    });
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.startMs - b.startMs);
  return out;
}

/** Drops what has fallen out of the guide's few days. */
function trimEpg(epg: Epg): Epg {
  const { from } = epgWindow();
  const out: Epg = {};
  for (const [key, list] of Object.entries(epg)) {
    const kept = list.filter((p) => p.endMs > from);
    if (kept.length) out[key] = kept;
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
    num?: string | number;
    name?: string;
    stream_icon?: string;
    epg_channel_id?: string;
    category_id?: string | number;
  }>;
  return streams
    .filter((s) => s.stream_id != null)
    .map((s) => {
      const number = Number(s.num);
      return {
        id: `${playlistId}:${s.stream_id}`,
        name: s.name?.trim() || `Channel ${s.stream_id}`,
        url: `${cleanBase}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${s.stream_id}.ts`,
        logo: s.stream_icon || undefined,
        tvgId: s.epg_channel_id?.trim() || undefined,
        group: catMap.get(String(s.category_id ?? '')) || 'General',
        playlistId,
        number: Number.isFinite(number) && number > 0 ? number : undefined,
      };
    });
}

/** The key a channel's programmes are kept under. */
export const epgKeys = (ch: IptvChannel): string[] =>
  ch.tvgId ? [ch.tvgId.toLowerCase(), ch.name.toLowerCase()] : [ch.name.toLowerCase()];

export function programmesOf(epg: Epg, ch: IptvChannel): EpgProgramme[] {
  for (const key of epgKeys(ch)) {
    const list = epg[key];
    if (list?.length) return list;
  }
  return [];
}

let epgRun: Promise<void> | null = null;

/** A big guide can take minutes to download and read on a TV box. */
const GUIDE_TIMEOUT_MS = 10 * 60_000;

type GuideRow = [string, number, number, string, string | null, string | null];

/**
 * A guide's programmes for `wanted`'s channels. The Android app reads it as it
 * downloads, which a provider's guide of hundreds of megabytes needs, and
 * hands over the rows as a file; elsewhere the page reads it itself.
 */
async function readGuide(url: string, wanted: ReadonlySet<string>): Promise<Epg> {
  const bridge = appBridge();
  if (!bridge || bridge.platform !== 'android') {
    return parseXmltv(await fetchIptvText(url), wanted);
  }
  const id = `epg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { from, to } = epgWindow();
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      unsub();
      reject(new Error('The guide took too long to load'));
    }, GUIDE_TIMEOUT_MS);
    const unsub = bridge.subscribe((raw) => {
      const msg = raw as unknown as { type?: string; id?: string; ok?: boolean; error?: string };
      if (msg.type !== 'onda-epg-result' || msg.id !== id) return;
      window.clearTimeout(timer);
      unsub();
      if (msg.ok) resolve();
      else reject(new Error(msg.error || 'The guide did not load'));
    });
    bridge.send({
      type: 'onda-epg',
      id,
      url,
      keys: [...wanted],
      from,
      to,
      descMax: DESCRIPTION_MAX,
    } as never);
  });
  const res = await fetch(`/__epg/${id}`);
  if (!res.ok) throw new Error(`The guide did not load (${res.status})`);
  const rows = (await res.json()) as GuideRow[];
  const out: Epg = {};
  for (const [key, startMs, endMs, title, sub, desc] of rows) {
    (out[key] ??= []).push({
      title,
      startMs,
      endMs,
      ...(sub && { sub }),
      ...(desc && { desc }),
    });
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.startMs - b.startMs);
  return out;
}

/** Fetches every playlist's guide again, merging them; the later playlist wins a channel. */
export function refreshEpg(): Promise<void> {
  return (epgRun ??= (async () => {
    const { playlists, channels } = state.get();
    const urls = playlists
      .map((p) => p.epgUrl?.trim())
      .filter((u): u is string => !!u);
    if (!urls.length) return;
    update({ epgBusy: true });
    try {
      const wanted = new Set<string>();
      for (const ch of channels) epgKeys(ch).forEach((key) => wanted.add(key));
      const merged: Epg = {};
      let fetched = false;
      let failed: string | null = null;
      for (const u of urls) {
        try {
          const parsed = await readGuide(u, wanted);
          if (!Object.keys(parsed).length)
            failed = 'The guide has no programmes for these channels.';
          Object.assign(merged, parsed);
          fetched = true;
        } catch (e) {
          // The other feeds still load.
          failed = e instanceof Error ? e.message : String(e);
        }
      }
      update({ epgError: failed });
      shortTried.clear();
      if (fetched) {
        const at = Date.now();
        update({ epg: merged, epgFetchedAt: at });
        await saveEpg(merged, at);
      }
    } finally {
      update({ epgBusy: false });
      epgRun = null;
    }
  })());
}

const shortTried = new Set<string>();

const fromBase64 = (value: string | undefined): string => {
  if (!value) return '';
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
  } catch {
    return value;
  }
};

/**
 * An Xtream provider's own few programmes for channels its guide leaves out,
 * as an IPTV player asks for the channel on show: once each, kept until the
 * guide is read again.
 */
export async function fillShortEpg(channelIds: readonly string[]): Promise<void> {
  const { channels, playlists } = state.get();
  const added: Epg = {};
  for (const id of channelIds) {
    if (shortTried.has(id)) continue;
    const ch = channels.find((c) => c.id === id);
    const playlist = ch && playlists.find((p) => p.id === ch.playlistId);
    if (!ch || playlist?.kind !== 'xtream' || !playlist.username || !playlist.password) continue;
    if (programmesOf(state.get().epg, ch).length) continue;
    shortTried.add(id);
    const streamId = ch.id.slice(ch.playlistId.length + 1);
    const base = playlist.url.replace(/\/+$/, '');
    const auth = `username=${encodeURIComponent(playlist.username)}&password=${encodeURIComponent(playlist.password)}`;
    try {
      const text = await fetchIptvText(
        `${base}/player_api.php?${auth}&action=get_short_epg&stream_id=${encodeURIComponent(streamId)}&limit=12`
      );
      const listings =
        (JSON.parse(text) as {
          epg_listings?: Array<{
            title?: string;
            description?: string;
            start_timestamp?: string | number;
            stop_timestamp?: string | number;
          }>;
        }).epg_listings ?? [];
      const list: EpgProgramme[] = [];
      for (const l of listings) {
        const startMs = Number(l.start_timestamp) * 1000;
        const endMs = Number(l.stop_timestamp) * 1000;
        const title = fromBase64(l.title).trim();
        if (!title || !(endMs > startMs)) continue;
        const desc = fromBase64(l.description).trim().slice(0, DESCRIPTION_MAX);
        list.push({ title, startMs, endMs, ...(desc && { desc }) });
      }
      if (list.length) added[epgKeys(ch)[0]] = list.sort((a, b) => a.startMs - b.startMs);
    } catch {
      // The provider has none for it; the channel shows without a guide.
    }
  }
  if (Object.keys(added).length) update({ epg: { ...state.get().epg, ...added } });
}

/**
 * The guide again when it is older than the refresh setting asks, or when
 * there is none; a failed fetch waits a while before it is tried again.
 */
export async function refreshEpgIfStale(): Promise<void> {
  await loadIptv();
  const { epgFetchedAt, epgRefreshHours, playlists } = state.get();
  if (!playlists.some((p) => p.epgUrl)) return;
  const age = Date.now() - epgFetchedAt;
  const due = !epgFetchedAt || (epgRefreshHours > 0 && age > epgRefreshHours * HOUR_MS);
  if (!due || Date.now() - epgTriedAt < EPG_RETRY_MS) return;
  epgTriedAt = Date.now();
  await refreshEpg();
}

function setChannels(playlists: IptvPlaylist[], channels: IptvChannel[]) {
  update({ playlists, channels });
  writeJson(PLAYLISTS_KEY, playlists);
  void saveChannels(channels);
}

async function addM3u(name: string, url: string, epgUrl?: string) {
  update({ busy: true, error: null });
  try {
    await loadIptv();
    const text = await fetchIptvText(url.trim());
    const id = `m3u-${Date.now()}`;
    const parsed = parseM3u(text, id);
    if (parsed.length === 0) {
      throw new Error('No channels found in this M3U playlist.');
    }
    // The playlist's own guide (x-tvg-url / url-tvg) where none is given.
    const headerEpg = text
      .slice(0, 1024)
      .match(/(?:x-tvg-url|url-tvg)="([^"]+)"/i)?.[1];
    const resolvedEpg = epgUrl?.trim() || headerEpg || undefined;
    const { playlists, channels } = state.get();
    setChannels(
      [
        ...playlists,
        {
          id,
          name: name.trim() || 'M3U Playlist',
          kind: 'm3u',
          url: url.trim(),
          epgUrl: resolvedEpg,
          channelCount: parsed.length,
          updatedAt: Date.now(),
        },
      ],
      [...channels, ...parsed]
    );
    if (resolvedEpg) void refreshEpg();
  } catch (e) {
    update({ error: e instanceof Error ? e.message : 'Failed to load playlist' });
    throw e;
  } finally {
    update({ busy: false });
  }
}

async function addXtream(
  name: string,
  serverUrl: string,
  username: string,
  password: string,
  epgUrl?: string
) {
  update({ busy: true, error: null });
  try {
    await loadIptv();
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
    const { playlists, channels } = state.get();
    setChannels(
      [
        ...playlists,
        {
          id,
          name: name.trim() || 'Xtream IPTV',
          kind: 'xtream',
          url: cleanBase,
          username: username.trim(),
          password: password.trim(),
          epgUrl: resolvedEpg,
          channelCount: parsed.length,
          updatedAt: Date.now(),
        },
      ],
      [...channels, ...parsed]
    );
    void refreshEpg();
  } catch (e) {
    update({ error: e instanceof Error ? e.message : 'Failed to connect to Xtream' });
    throw e;
  } finally {
    update({ busy: false });
  }
}

/** Playlists are read again when the newest copy is older than a day. */
const PLAYLIST_STALE_MS = 24 * 60 * 60 * 1000;

let playlistRun: Promise<void> | null = null;

/**
 * Reads every playlist again, for the provider's changes and anything a newer
 * parser reads, such as channel numbers. One that fails keeps its channels.
 */
export function refreshPlaylists(): Promise<void> {
  return (playlistRun ??= (async () => {
    update({ busy: true, error: null });
    try {
      await loadIptv();
      const read = await Promise.all(
        state.get().playlists.map(async (p) => {
          try {
            const channels =
              p.kind === 'xtream'
                ? await fetchXtreamChannels(p.url, p.username ?? '', p.password ?? '', p.id)
                : parseM3u(await fetchIptvText(p.url), p.id);
            return channels.length ? { id: p.id, channels } : null;
          } catch {
            return null;
          }
        })
      );
      const fresh = new Map(
        read.filter((r) => r !== null).map((r) => [r.id, r.channels] as const)
      );
      if (!fresh.size) return;
      const { playlists, channels } = state.get();
      const now = Date.now();
      setChannels(
        playlists.map((p) =>
          fresh.has(p.id)
            ? { ...p, channelCount: fresh.get(p.id)!.length, updatedAt: now }
            : p
        ),
        playlists.flatMap(
          (p) => fresh.get(p.id) ?? channels.filter((c) => c.playlistId === p.id)
        )
      );
    } finally {
      update({ busy: false });
      playlistRun = null;
    }
  })());
}

/** The playlists, then the guide, again where they are old. */
export async function refreshIptvIfStale(): Promise<void> {
  await loadIptv();
  const { playlists, channels } = state.get();
  // Channels lost from storage come back from their playlists.
  const lost = playlists.length > 0 && !channels.length;
  if (lost || playlists.some((p) => Date.now() - p.updatedAt > PLAYLIST_STALE_MS))
    await refreshPlaylists();
  await refreshEpgIfStale();
}

function removePlaylist(playlistId: string) {
  const { playlists, channels } = state.get();
  setChannels(
    playlists.filter((p) => p.id !== playlistId),
    channels.filter((c) => c.playlistId !== playlistId)
  );
}

export function toggleIptvFavourite(channelId: string) {
  const { favs } = state.get();
  const next = favs.includes(channelId)
    ? favs.filter((id) => id !== channelId)
    : [channelId, ...favs];
  update({ favs: next });
  writeJson(FAVS_KEY, next);
}

/**
 * A logo's address the page can load. In the Android app the page is a secure
 * origin, where an http image is upgraded to https and fails on most logo
 * hosts, so the app fetches it in the page's place.
 */
export function logoSrc(logo: string | undefined): string | undefined {
  if (!logo?.startsWith('http://')) return logo;
  if (window.location.host !== 'appassets.androidplatform.net') return logo;
  return `/__image?u=${encodeURIComponent(logo)}`;
}

/** A channel of the IPTV playlists, by its id; for a reminder, say. */
export const iptvChannelById = (id: string): IptvChannel | undefined =>
  state.get().channels.find((c) => c.id === id);

/** The IPTV playlists, their channels and guide, shared by every screen that shows them. */
export function useIptvStore() {
  React.useEffect(() => void loadIptv(), []);
  const s = useLive(state);
  const currentProgramme = React.useCallback(
    (ch: IptvChannel, nowMs: number): EpgProgramme | undefined =>
      programmesOf(s.epg, ch).find((p) => p.startMs <= nowMs && nowMs < p.endMs),
    [s.epg]
  );
  return {
    ...s,
    addM3u,
    addXtream,
    removePlaylist,
    toggleFav: toggleIptvFavourite,
    refreshEpg,
    setEpgRefreshHours,
    currentProgramme,
  };
}
