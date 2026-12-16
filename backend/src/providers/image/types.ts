/** Platform interface for picture generation. Knows nothing of projects or stories. */

export type ImageShape = 'portrait' | 'square' | 'landscape';

export interface ReferenceImage {
  data: Uint8Array;
  mime: string;
}

export interface ImageRequest {
  prompt: string;
  shape: ImageShape;
  /** Earlier pictures to keep characters and style consistent with. */
  references: ReferenceImage[];
  /**
   * Width ÷ height wanted, overriding `shape` (a wraparound cover is about 1.45). Each model
   * paints its own nearest supported shape; the caller crops to the exact size.
   */
  aspect?: number;
  /** Paint at the model's largest size, for print (Nano Banana Pro at 4K). */
  large?: boolean;
  signal?: AbortSignal;
}

/** Token counts as the vendor reported them; zero where it reports nothing. */
export interface ImageUsage {
  textIn: number;
  imageIn: number;
  textOut: number;
  imageOut: number;
}

export interface ImageResult {
  data: Uint8Array;
  mime: string;
  /** The model as the vendor named it in the reply, when it did. */
  model: string;
  usage: ImageUsage;
  /** Text the model returned alongside (or instead of) the picture. */
  note: string;
}

/** One image model of one vendor. */
export interface ImageModel {
  readonly provider: string;
  readonly model: string;
  readonly label: string;
  readonly note: string;
  readonly maxReferences: number;
  /** It paints larger than its standard size when asked (`large`). */
  readonly paintsLarge: boolean;
  generate(req: ImageRequest): Promise<ImageResult>;
}

/** The ratio from `choices` ("W:H") nearest to `aspect`, compared on a log scale so wide and tall count alike. */
export function nearestRatio<T extends string>(aspect: number, choices: readonly T[], ratio: (c: T) => number): T {
  let best = choices[0] as T;
  for (const c of choices) if (Math.abs(Math.log(ratio(c) / aspect)) < Math.abs(Math.log(ratio(best) / aspect))) best = c;
  return best;
}

export class ImageRefusedError extends Error {}
