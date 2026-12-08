// Deezer's public catalog API: no key, generous limits, and a popularity `rank` on every track.
// Used by the prompt generator (whole discographies) and by the answer judge (one lookup per miss).
// Server and Node only: the browser can't call it (no CORS).

const BASE = "https://api.deezer.com";

export type DeezerArtist = { id: number; name: string; nb_fan?: number };
export type DeezerAlbum = { id: number; title: string; record_type?: string; release_date?: string; fans?: number };
export type DeezerTrack = {
  id: number;
  title: string;
  /** Title without the version tag: "Shake It Off" for "Shake It Off (Taylor's Version)". */
  title_short: string;
  title_version?: string;
  /** Popularity, roughly 0 to 1,000,000. Higher is more played. */
  rank: number;
  artist: DeezerArtist;
  contributors?: DeezerArtist[];
  album?: DeezerAlbum;
  release_date?: string;
};

type Page<T> = { data?: T[]; total?: number; next?: string; error?: { message?: string; code?: number } };

/** One GET with a timeout and a retry on Deezer's quota error (code 4). */
export async function deezer<T>(path: string, params: Record<string, string | number> = {}, timeoutMs = 4000): Promise<T> {
  const url = new URL(path.startsWith("http") ? path : BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Deezer ${res.status} for ${url.pathname}`);
    const body = (await res.json()) as T & { error?: { code?: number; message?: string } };
    if (body.error?.code === 4) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    if (body.error) throw new Error(`Deezer error ${body.error.code}: ${body.error.message}`);
    return body;
  }
  throw new Error("Deezer quota exceeded");
}

/** Every item of a paged list endpoint, up to `max`. */
export async function deezerAll<T>(path: string, params: Record<string, string | number> = {}, max = 2000): Promise<T[]> {
  const out: T[] = [];
  let page = await deezer<Page<T>>(path, { limit: 100, ...params });
  for (;;) {
    out.push(...(page.data ?? []));
    if (!page.next || out.length >= max) return out.slice(0, max);
    page = await deezer<Page<T>>(page.next);
  }
}

export async function findArtist(name: string): Promise<DeezerArtist | null> {
  const page = await deezer<Page<DeezerArtist>>("/search/artist", { q: name, limit: 5 });
  return page.data?.[0] ?? null;
}

/** Tracks matching a title by one artist, best ranked first. Deezer's search is loose, so callers re-check titles. */
export async function searchTracks(artist: string, title: string, limit = 15): Promise<DeezerTrack[]> {
  const q = `artist:"${artist.replace(/"/g, "")}" track:"${title.replace(/"/g, "")}"`;
  const page = await deezer<Page<DeezerTrack>>("/search", { q, limit });
  return page.data ?? [];
}

/** Tracks matching a title by anyone, best ranked first. */
export async function searchAnyTrack(title: string, limit = 15): Promise<DeezerTrack[]> {
  const page = await deezer<Page<DeezerTrack>>("/search", { q: `track:"${title.replace(/"/g, "")}"`, limit });
  return page.data ?? [];
}

export const artistAlbums = (id: number) => deezerAll<DeezerAlbum>(`/artist/${id}/albums`);
export const albumTracks = (id: number) => deezerAll<DeezerTrack>(`/album/${id}/tracks`);
export const artistTop = (id: number) => deezerAll<DeezerTrack>(`/artist/${id}/top`, {}, 100);
export const getAlbum = (id: number) => deezer<DeezerAlbum & { tracks?: Page<DeezerTrack> }>(`/album/${id}`);
