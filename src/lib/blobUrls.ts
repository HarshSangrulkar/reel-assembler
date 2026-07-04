import { getBlob } from "./db";

const cache = new Map<string, string>();

export async function useBlobUrl(projectId: string, assetId: string): Promise<string | null> {
  const key = `${projectId}:${assetId}`;
  if (cache.has(key)) return cache.get(key)!;
  const b = await getBlob(projectId, assetId);
  if (!b) return null;
  const url = URL.createObjectURL(b);
  cache.set(key, url);
  return url;
}

export function revokeAll() {
  for (const u of cache.values()) URL.revokeObjectURL(u);
  cache.clear();
}