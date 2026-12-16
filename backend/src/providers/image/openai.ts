import OpenAI, { toFile } from 'openai';
import { ImageRefusedError, nearestRatio, type ImageModel, type ImageRequest, type ImageResult, type ImageShape } from './types';

/** OpenAI's fixed sizes for its GPT Image models (developers.openai.com, 2026-12-02). */
const SIZES: Record<ImageShape, '1024x1536' | '1024x1024' | '1536x1024'> = { portrait: '1024x1536', square: '1024x1024', landscape: '1536x1024' };

/**
 * GPT Image. With references the picture is made by the edits endpoint, which takes up
 * to 16 input images; without, by generations. Both always return base64 PNG here.
 */
export class OpenAiImageModel implements ImageModel {
  readonly provider = 'openai';
  readonly maxReferences = 16;
  readonly paintsLarge = false;
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    readonly label: string,
    readonly note: string,
    private readonly quality: 'low' | 'medium' | 'high',
  ) {
    this.client = new OpenAI({ apiKey });
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    const size = req.aspect ? nearestRatio(req.aspect, Object.values(SIZES), (s) => Number(s.split('x')[0]) / Number(s.split('x')[1])) : SIZES[req.shape];
    const common = { model: this.model, prompt: req.prompt, size, quality: this.quality, output_format: 'png' as const, n: 1 };
    const res = req.references.length
      ? await this.client.images.edit(
          {
            ...common,
            image: await Promise.all(req.references.map((r, i) => toFile(Buffer.from(r.data), `reference-${i + 1}.${r.mime.split('/')[1] ?? 'png'}`, { type: r.mime }))),
          },
          { signal: req.signal },
        )
      : await this.client.images.generate(common, { signal: req.signal });
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new ImageRefusedError('OpenAI returned no picture.');
    const u = res.usage;
    const imageIn = u?.input_tokens_details?.image_tokens ?? 0;
    return {
      data: new Uint8Array(Buffer.from(b64, 'base64')),
      mime: 'image/png',
      model: this.model,
      usage: {
        textIn: u?.input_tokens_details?.text_tokens ?? Math.max(0, (u?.input_tokens ?? 0) - imageIn),
        imageIn,
        textOut: u?.output_tokens_details?.text_tokens ?? 0,
        imageOut: u?.output_tokens_details?.image_tokens ?? u?.output_tokens ?? 0,
      },
      note: '',
    };
  }
}
