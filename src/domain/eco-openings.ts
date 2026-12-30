/**
 * Offline ECO Opening lookup using CC0-1.0 lichess-org/chess-openings data
 * compiled into /data/eco-epd.json (keyed by 4-field canonical EPD).
 */
export interface EcoOpening {
  readonly eco: string;
  readonly name: string;
}

export type EcoEpdTable = Readonly<Record<string, readonly [string, string]>>;

let cachedTable: EcoEpdTable | null = null;
let loadPromise: Promise<EcoEpdTable> | null = null;

export function lookupEcoByEpd(table: EcoEpdTable | null, epd: string | null | undefined): EcoOpening | null {
  if (!table || !epd) return null;
  const hit = table[epd];
  return hit ? { eco: hit[0], name: hit[1] } : null;
}

/** Finds the deepest matching ECO opening along a sequence of ply canonical EPDs. */
export function findDeepestEcoMatch(
  table: EcoEpdTable | null,
  epds: readonly string[],
): { readonly eco: string; readonly name: string; readonly matchedPly: number } | null {
  if (!table) return null;
  let best: { eco: string; name: string; matchedPly: number } | null = null;
  for (let i = 0; i < epds.length; i++) {
    const epd = epds[i];
    if (!epd) continue;
    const hit = table[epd];
    if (hit) {
      best = { eco: hit[0], name: hit[1], matchedPly: i + 1 };
    }
  }
  return best;
}

export async function loadBrowserEcoTable(): Promise<EcoEpdTable> {
  if (cachedTable) return cachedTable;
  if (!loadPromise) {
    loadPromise = fetch("/data/eco-epd.json")
      .then((res) => (res.ok ? (res.json() as Promise<EcoEpdTable>) : {}))
      .then((data) => {
        cachedTable = data;
        return data;
      })
      .catch(() => {
        cachedTable = {};
        return {};
      });
  }
  return loadPromise;
}
