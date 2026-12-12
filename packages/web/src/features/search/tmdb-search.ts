import { useQuery } from '@tanstack/react-query';
import type { BaseItemDto } from '@/lib/jellyfin/types';

export interface DiscoverHit {
  /** Packed 32-hex AIOStreams Jellyfin item ID (`0xa1...`) that resolves metadata + stream links. */
  packedId: string;
  title: string;
  year?: number;
  kind: 'movie' | 'series';
  posterUrl: string | null;
  rating?: number;
  overview?: string;
  tmdbId?: number;
  imdbId?: string;
}

const MARK_PACKED = 0xa1;
const KIND_CODES = { movie: 1, series: 2 } as const;
const ID_TYPE_CODES = { imdbId: 1, themoviedbId: 2 } as const;
const MEDIA_TYPE_CODES = { movie: 1, series: 2 } as const;
const MAX48 = 2 ** 48 - 1;

/**
 * Packs a TMDB or IMDb ID into AIOStreams's stateless 16-byte (`0xa1`) Jellyfin
 * item ID so `/item/<id>` resolves metadata and fetches stream links even for
 * titles not present in the server's catalog search.
 * Mirrors `tryPack` in `packages/core/src/jellyfin/ids.ts`.
 */
export function packContentId(
  kind: 'movie' | 'series',
  idType: 'imdbId' | 'themoviedbId',
  numericId: number
): string | null {
  if (!Number.isInteger(numericId) || numericId < 0 || numericId > MAX48) {
    return null;
  }
  const bytes = new Uint8Array(16);
  bytes[0] = MARK_PACKED;
  bytes[1] = (KIND_CODES[kind] << 4) | ID_TYPE_CODES[idType];
  bytes[2] = MEDIA_TYPE_CODES[kind];
  let n = BigInt(numericId);
  for (let i = 8; i >= 3; i--) {
    bytes[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  // season = NONE16 (0xffff), episode = NONE16 (0xffff)
  bytes[9] = 0xff;
  bytes[10] = 0xff;
  bytes[11] = 0xff;
  bytes[12] = 0xff;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function normTitle(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

interface TmdbMultiResult {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  vote_average?: number;
  overview?: string;
}

interface CinemetaMeta {
  id?: string;
  name?: string;
  releaseInfo?: string;
  poster?: string;
  imdbRating?: string;
  description?: string;
}

const TMDB_TOKEN =
  (import.meta.env as Record<string, string | undefined>)
    .PUBLIC_TMDB_ACCESS_TOKEN ?? '';

async function searchTmdb(
  query: string,
  signal?: AbortSignal
): Promise<DiscoverHit[]> {
  if (!TMDB_TOKEN) return [];
  const url = `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(query)}&include_adult=false&language=en-US&page=1`;
  const res = await fetch(url, {
    signal,
    headers: {
      Authorization: `Bearer ${TMDB_TOKEN}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: TmdbMultiResult[] };
  const hits: DiscoverHit[] = [];
  for (const r of data.results ?? []) {
    if (r.media_type !== 'movie' && r.media_type !== 'tv') continue;
    const kind: 'movie' | 'series' = r.media_type === 'tv' ? 'series' : 'movie';
    const packedId = packContentId(kind, 'themoviedbId', r.id);
    if (!packedId) continue;
    const title = (r.title || r.name || '').trim();
    if (!title) continue;
    const dateStr = r.release_date || r.first_air_date || '';
    const yearNum = Number(dateStr.slice(0, 4));
    hits.push({
      packedId,
      title,
      year: Number.isFinite(yearNum) && yearNum > 1800 ? yearNum : undefined,
      kind,
      posterUrl: r.poster_path
        ? `https://image.tmdb.org/t/p/w342${r.poster_path}`
        : null,
      rating:
        r.vote_average && r.vote_average > 0
          ? Math.round(r.vote_average * 10) / 10
          : undefined,
      overview: r.overview || undefined,
      tmdbId: r.id,
    });
    if (hits.length >= 12) break;
  }
  return hits;
}

async function searchCinemeta(
  query: string,
  signal?: AbortSignal
): Promise<DiscoverHit[]> {
  const encoded = encodeURIComponent(query);
  const [moviesRes, seriesRes] = await Promise.allSettled([
    fetch(`https://v3-cinemeta.strem.io/catalog/movie/top/search=${encoded}.json`, {
      signal,
    }),
    fetch(`https://v3-cinemeta.strem.io/catalog/series/top/search=${encoded}.json`, {
      signal,
    }),
  ]);
  const parse = async (
    settled: PromiseSettledResult<Response>,
    kind: 'movie' | 'series'
  ): Promise<DiscoverHit[]> => {
    if (settled.status !== 'fulfilled' || !settled.value.ok) return [];
    const data = (await settled.value.json()) as { metas?: CinemetaMeta[] };
    const out: DiscoverHit[] = [];
    for (const m of (data.metas ?? []).slice(0, 8)) {
      const imdb = m.id?.match(/^tt(\d+)$/i);
      if (!imdb || !m.name) continue;
      const packedId = packContentId(kind, 'imdbId', Number(imdb[1]));
      if (!packedId) continue;
      const yearMatch = m.releaseInfo?.match(/\d{4}/);
      const ratingNum = m.imdbRating ? Number(m.imdbRating) : undefined;
      out.push({
        packedId,
        title: m.name,
        year: yearMatch ? Number(yearMatch[0]) : undefined,
        kind,
        posterUrl: m.poster || null,
        rating:
          ratingNum && Number.isFinite(ratingNum) ? ratingNum : undefined,
        overview: m.description || undefined,
        imdbId: m.id,
      });
    }
    return out;
  };
  const [movies, series] = await Promise.all([
    parse(moviesRes, 'movie'),
    parse(seriesRes, 'series'),
  ]);
  // Interleave movies and series
  const combined: DiscoverHit[] = [];
  const max = Math.max(movies.length, series.length);
  for (let i = 0; i < max && combined.length < 12; i++) {
    if (movies[i]) combined.push(movies[i]);
    if (series[i] && combined.length < 12) combined.push(series[i]);
  }
  return combined;
}

/**
 * Apple Onda's second search source: queries TMDB (or Cinemeta fallback) for
 * titles the server's catalog search didn't return, deduplicates against
 * server results, and packs each discovery into a resolvable AIOStreams item ID
 * so clicking it fetches metadata and stream links immediately.
 */
export function useDiscoverSearch(
  query: string,
  serverItems: BaseItemDto[],
  enabled: boolean
) {
  const trimmed = query.trim();
  const canRun = enabled && trimmed.length >= 3;

  const result = useQuery({
    queryKey: ['onda-discover-search', trimmed.toLowerCase()],
    enabled: canRun,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const tmdbHits = await searchTmdb(trimmed, signal).catch(() => []);
      if (tmdbHits.length > 0) return tmdbHits;
      return searchCinemeta(trimmed, signal).catch(() => []);
    },
  });

  // Filter out titles already present in the server's search results.
  const serverTmdbIds = new Set<string>();
  const serverImdbIds = new Set<string>();
  const serverKeys = new Set<string>();
  for (const item of serverItems) {
    const pids = item.ProviderIds as Record<string, string | undefined> | undefined;
    if (pids?.Tmdb) serverTmdbIds.add(String(pids.Tmdb));
    if (pids?.Imdb) serverImdbIds.add(String(pids.Imdb).toLowerCase());
    if (item.Name) {
      const key = `${normTitle(item.Name)}|${item.ProductionYear ?? ''}`;
      serverKeys.add(key);
      serverKeys.add(normTitle(item.Name));
    }
  }

  const discoveries = (result.data ?? []).filter((hit) => {
    if (hit.tmdbId && serverTmdbIds.has(String(hit.tmdbId))) return false;
    if (hit.imdbId && serverImdbIds.has(hit.imdbId.toLowerCase())) return false;
    const titleKey = normTitle(hit.title);
    if (hit.year && serverKeys.has(`${titleKey}|${hit.year}`)) return false;
    if (!hit.year && serverKeys.has(titleKey)) return false;
    return true;
  });

  return {
    discoveries,
    isLoading: canRun && result.isLoading,
  };
}
