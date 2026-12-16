import { env } from '../../env';
import { isOpenAiHost } from '../llm/openaiCompatible';
import { GeminiImageModel } from './gemini';
import { OpenAiImageModel } from './openai';
import type { ImageModel } from './types';

/**
 * The image models that have keys, Gemini's first (spec §10.2: the author picks per
 * picture). Model ids checked against the vendors' docs on 2026-12-02: Nano Banana Pro
 * (gemini-3-pro-image) keeps characters most consistent; Nano Banana 2.1 is Google's
 * current fast model; GPT-Image-2.6 Sunburst is for detailed work and Flare for quick drafts.
 */
export function imageModels(): ImageModel[] {
  const e = env();
  const models: ImageModel[] = [];
  if (e.GEMINI_API_KEY) {
    models.push(
      new GeminiImageModel(e.GEMINI_API_KEY, 'gemini-3-pro-image', 'Gemini Nano Banana Pro', 'Best at keeping characters the same from picture to picture', 14, true),
      new GeminiImageModel(e.GEMINI_API_KEY, 'gemini-nano-banana-2.1', 'Gemini Nano Banana 2.1', 'Fast and cheaper; good for trying ideas', 14),
    );
  }
  if (e.OPENAI_API_KEY && isOpenAiHost(e.OPENAI_BASE_URL)) {
    models.push(
      new OpenAiImageModel(e.OPENAI_API_KEY, 'gpt-image-2.6-sunburst', 'GPT Image 2.6 Sunburst', 'Detailed pictures, high quality', 'high'),
      new OpenAiImageModel(e.OPENAI_API_KEY, 'gpt-image-2.6-flare', 'GPT Image 2.6 Flare', 'Quick drafts, medium quality', 'medium'),
    );
  }
  return models;
}

/** The model with this "provider/model" id, if it has a key. */
export function imageModel(id: string): ImageModel | null {
  return imageModels().find((m) => `${m.provider}/${m.model}` === id) ?? null;
}

export { ImageRefusedError } from './types';
export type { ImageModel, ImageRequest, ImageResult, ImageShape, ImageUsage, ReferenceImage } from './types';
