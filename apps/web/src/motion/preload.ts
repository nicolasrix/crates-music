const KEEP = 24;
let kept: { url: string; img: HTMLImageElement }[] = [];

/** Loads a picture that is about to be needed. The browser shows it at once as
 *  long as somebody still holds it, so the last few are held on to. */
export function preload(url: string | null | undefined): Promise<unknown> {
  if (!url) return Promise.resolve();
  const known = kept.find((k) => k.url === url);
  const img = known?.img ?? new Image();
  if (!known) img.src = url;
  kept = [{ url, img }, ...kept.filter((k) => k.url !== url)].slice(0, KEEP);
  return img.decode().catch(() => {});
}
