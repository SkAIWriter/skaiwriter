import { GoogleGenAI, Modality, type ModalityTokenCount } from '@google/genai';
import { ImageRefusedError, nearestRatio, type ImageModel, type ImageRequest, type ImageResult, type ImageShape } from './types';

const ASPECT: Record<ImageShape, string> = { portrait: '3:4', square: '1:1', landscape: '4:3' };
/** Every aspect ratio Gemini's image models take (ai.google.dev, 2026-12-07). */
const RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'] as const;
const ratio = (r: string) => {
  const [w, h] = r.split(':').map(Number);
  return (w ?? 1) / (h ?? 1);
};
/** 2K prints cleanly at book sizes; Nano Banana Pro charges the same for 1K and 2K. */
const IMAGE_SIZE = '2K';
/** 4K for a whole cover at 300 DPI; only Nano Banana Pro paints it. */
const LARGE_SIZE = '4K';

function tokens(details: ModalityTokenCount[] | undefined, modality: 'IMAGE' | 'TEXT'): number {
  return (details ?? []).filter((d) => d.modality === modality).reduce((n, d) => n + (d.tokenCount ?? 0), 0);
}

/** Gemini's image models ("Nano Banana"), which take earlier pictures as references for consistent characters. */
export class GeminiImageModel implements ImageModel {
  readonly provider = 'gemini';
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    readonly label: string,
    readonly note: string,
    readonly maxReferences: number,
    readonly paintsLarge = false,
  ) {
    this.client = new GoogleGenAI({ apiKey });
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    const res = await this.client.models.generateContent({
      model: this.model,
      contents: [
        {
          role: 'user',
          parts: [...req.references.map((r) => ({ inlineData: { mimeType: r.mime, data: Buffer.from(r.data).toString('base64') } })), { text: req.prompt }],
        },
      ],
      config: {
        responseModalities: [Modality.IMAGE, Modality.TEXT],
        imageConfig: { aspectRatio: req.aspect ? nearestRatio(req.aspect, RATIOS, ratio) : ASPECT[req.shape], imageSize: req.large && this.paintsLarge ? LARGE_SIZE : IMAGE_SIZE },
        abortSignal: req.signal,
      },
    });
    const parts = res.candidates?.[0]?.content?.parts ?? [];
    const picture = parts.find((p) => p.inlineData?.data && !p.thought);
    const note = parts
      .filter((p) => p.text && !p.thought)
      .map((p) => p.text)
      .join('\n')
      .trim();
    if (!picture?.inlineData?.data) throw new ImageRefusedError(note || `Gemini returned no picture${res.candidates?.[0]?.finishReason ? ` (${res.candidates[0].finishReason})` : ''}.`);
    const u = res.usageMetadata;
    const imageIn = tokens(u?.promptTokensDetails, 'IMAGE');
    const imageOut = tokens(u?.candidatesTokensDetails, 'IMAGE');
    return {
      data: new Uint8Array(Buffer.from(picture.inlineData.data, 'base64')),
      mime: picture.inlineData.mimeType ?? 'image/png',
      model: res.modelVersion ?? this.model,
      usage: {
        textIn: Math.max(0, (u?.promptTokenCount ?? 0) - imageIn),
        imageIn,
        // Thinking is billed as text output.
        textOut: Math.max(0, (u?.candidatesTokenCount ?? 0) - imageOut) + (u?.thoughtsTokenCount ?? 0),
        imageOut,
      },
      note,
    };
  }
}
