const cache = new Map<string, string>();
const DEFAULT = "29 185 84";

/** Extract a vibrant accent color ("r g b") from an image URL (cached). */
export function extractColor(url: string | null | undefined): Promise<string> {
  if (!url) return Promise.resolve(DEFAULT);
  const hit = cache.get(url);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 24;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0, 24, 24);
        const d = ctx.getImageData(0, 0, 24, 24).data;
        let best = DEFAULT, bestScore = -1;
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const val = max / 255;
          const score = sat * 1.5 + val * (val > 0.2 ? 1 : 0);
          if (score > bestScore && val > 0.25) { bestScore = score; best = `${r} ${g} ${b}`; }
        }
        cache.set(url, best);
        resolve(best);
      } catch {
        resolve(DEFAULT);
      }
    };
    img.onerror = () => resolve(DEFAULT);
    img.src = url;
  });
}
