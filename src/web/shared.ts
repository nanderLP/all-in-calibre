/** Files from the Android share sheet, kept by sw.js until the server has them (docs/adr/0015). */
const CACHE = "shared";
/** One that can't be handed in for this long is given up, or it would come back every time. */
const KEPT_MS = 86_400_000;

export interface SharedFile {
  file: File;
  /** Call when the server has answered for it. */
  forget: () => Promise<unknown>;
}

export async function sharedFiles(): Promise<SharedFile[]> {
  if (!("caches" in window) || !(await caches.has(CACHE))) return [];
  const cache = await caches.open(CACHE);
  const files: SharedFile[] = [];
  for (const request of await cache.keys()) {
    const kept = await cache.match(request);
    if (!kept) continue;
    const forget = () => cache.delete(request);
    if (Date.now() - Number(kept.headers.get("x-shared-at")) > KEPT_MS) await forget();
    else files.push({ file: new File([await kept.blob()], decodeURIComponent(kept.headers.get("x-name") ?? "")), forget });
  }
  return files;
}
