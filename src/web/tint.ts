import { useEffect, useState } from "react";
import { api } from "./api.ts";

export interface Tint {
  /** A pale wash, for large areas. */
  wash: string;
  /** Deeper, for calendar ribbons; still light enough for dark text. */
  ribbon: string;
  /** Strong enough to stand out on a ribbon. */
  strong: string;
}

const PLAIN: Tint = { wash: "#f0f1f4", ribbon: "#d5d8df", strong: "#868d9d" };
const known = new Map<number, Promise<Tint>>();

/** A book's own colour, taken from its cover. */
export function useTint(bookId: number | null): Tint {
  const [tint, setTint] = useState(PLAIN);
  useEffect(() => {
    if (bookId === null) return setTint(PLAIN);
    let stale = false;
    if (!known.has(bookId)) known.set(bookId, fromCover(api.url.bookCover(bookId)));
    void known.get(bookId)!.then((found) => !stale && setTint(found));
    return () => void (stale = true);
  }, [bookId]);
  return tint;
}

async function fromCover(url: string): Promise<Tint> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    return PLAIN;
  }
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [24, 36];
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return PLAIN;
  context.drawImage(image, 0, 0, 24, 36);
  const { data } = context.getImageData(0, 0, 24, 36);

  // Strong colours count for more, so a white or black background doesn't grey the result.
  let [x, y, colour, weight] = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255];
    const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
    const chroma = max - min;
    if (chroma > 0.04) {
      const sector = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
      x += Math.cos((sector * Math.PI) / 3) * chroma;
      y += Math.sin((sector * Math.PI) / 3) * chroma;
      colour += chroma * chroma;
      weight += chroma;
    }
  }
  if (weight / (data.length / 4) < 0.03) return PLAIN;
  const hue = Math.round((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const strength = Math.min(1, (colour / weight) * 2);
  return {
    wash: `hsl(${hue} ${Math.round(20 + 30 * strength)}% 94%)`,
    ribbon: `hsl(${hue} ${Math.round(25 + 40 * strength)}% 82%)`,
    strong: `hsl(${hue} ${Math.round(25 + 35 * strength)}% 50%)`,
  };
}
