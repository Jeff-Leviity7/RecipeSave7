import { Injectable, inject, signal } from '@angular/core';
import { FunctionsError, httpsCallable } from 'firebase/functions';
import { environment } from '../environments/environment';
import { AuthService } from './auth.service';
import { blobToDataUri, shrinkImage } from './drive.service';
import { Crop, cropsFromReader } from './crop';
import { FirebaseService } from './firebase';
import { Recipe, normalizeRecipe } from './recipe';
import { RECIPE_PROMPT, recipeSchema } from './recipe-schema';
import { SettingsService } from './settings.service';

/** The free-scan function takes at most this many photos per card. */
export const MAX_PHOTOS_PER_CARD = 4;
/** Long side of the copy Gemini reads. Enough for small handwriting, and keeps requests small. */
const READ_MAX_SIDE = 1600;

export type ReadVia = 'free' | 'own-key';

export interface ReadResult {
  recipe: Recipe;
  via: ReadVia;
  /** Where the recipe is in each photo, as Gemini saw it; null keeps the whole photo. */
  crops: (Crop | null)[];
}

interface FreeScanResponse {
  recipe: unknown;
  costUsd: number;
  remainingThisWeekUsd: number;
}

interface ImagePart {
  mimeType: string;
  base64: string;
}

/**
 * Reads a recipe from card photos with Gemini.
 * First tries a free scan (the freeScan Cloud Function, paid by the host up to the weekly and
 * monthly dollar limits). If that is not possible and the user has their own Gemini key in
 * Settings, it calls Gemini directly from the browser with that key.
 */
@Injectable({ providedIn: 'root' })
export class ReaderService {
  private readonly firebase = inject(FirebaseService);
  private readonly auth = inject(AuthService);
  private readonly settings = inject(SettingsService).settings;

  /** What is left of this week's free scans, in dollars, after the last free scan. */
  readonly freeLeftUsd = signal<number | null>(null);
  /** Why the last scan could not be free, when it fell back to the user's key or failed. */
  readonly freeProblem = signal<string | null>(null);

  async read(photos: Blob[]): Promise<ReadResult> {
    if (!photos.length) throw new Error('Add a photo of the card first.');
    const images = await Promise.all(photos.slice(0, MAX_PHOTOS_PER_CARD).map(toImagePart));
    const result = (raw: unknown, via: ReadVia): ReadResult => {
      const photoCrops = (raw as { photoCrops?: unknown } | null)?.photoCrops;
      const crops = cropsFromReader(photoCrops, photos.length);
      // Shows in the browser console what Gemini said about the card's position, to check crops.
      console.info('RecipeSave7: Gemini photoCrops', JSON.stringify(photoCrops ?? null), '→ crops', JSON.stringify(crops));
      return { recipe: normalizeRecipe(raw, types), via, crops };
    };
    const types = this.settings().recipeTypes;
    const key = this.settings().geminiApiKey;

    if (this.firebase.configured && this.auth.user()) {
      try {
        const call = httpsCallable<{ images: ImagePart[]; types: string[] }, FreeScanResponse>(
          this.firebase.functions,
          'freeScan',
          { timeout: 310_000 }, // a bit longer than the function's own 300 s limit
        );
        const res = await call({ images, types });
        this.freeLeftUsd.set(res.data.remainingThisWeekUsd);
        this.freeProblem.set(null);
        return result(res.data.recipe, 'free');
      } catch (err) {
        const problem = freeScanProblem(err);
        this.freeProblem.set(problem);
        if (!key || (err instanceof FunctionsError && err.code === 'functions/invalid-argument')) {
          throw new Error(key || /gemini key/i.test(problem) ? problem : `${problem} You can also add your own Gemini key in Settings.`);
        }
      }
    } else if (!key) {
      throw new Error('Sign in with Google in Settings to use free scans, or add your own Gemini key there.');
    }

    return result(await this.readWithOwnKey(images, types, key), 'own-key');
  }

  /** Calls the Gemini API straight from the browser. The key goes only to Google. */
  private async readWithOwnKey(images: ImagePart[], types: string[], key: string): Promise<unknown> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${environment.geminiModel}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [...images.map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.base64 } })), { text: RECIPE_PROMPT }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: recipeSchema(types),
          // Copying a card needs little reasoning; low thinking is much faster and cheaper.
          thinkingConfig: { thinkingLevel: 'LOW' },
          maxOutputTokens: 8192, // a card is a few hundred tokens; stops a runaway answer
        },
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = body?.error?.message ?? `status ${res.status}`;
      if (res.status === 400 && /api key/i.test(msg)) throw new Error('Google did not accept your Gemini key. Check it in Settings.');
      if (res.status === 429) throw new Error('Your Gemini key has reached its rate limit. Wait a minute and read again.');
      throw new Error(`Gemini said: ${msg}`);
    }
    const parts: { text?: string; thought?: boolean }[] = body?.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join('');
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('Gemini returned something that was not a recipe. Read the card again.');
    }
  }
}

async function toImagePart(photo: Blob): Promise<ImagePart> {
  const small = await shrinkImage(photo, READ_MAX_SIDE);
  const uri = await blobToDataUri(small);
  return { mimeType: 'image/jpeg', base64: uri.slice(uri.indexOf(',') + 1) };
}

/** A sentence for the user about why a free scan did not happen. */
function freeScanProblem(err: unknown): string {
  if (!(err instanceof FunctionsError)) return err instanceof Error ? err.message : String(err);
  switch (err.code) {
    case 'functions/resource-exhausted':
    case 'functions/failed-precondition':
    case 'functions/invalid-argument':
    case 'functions/unavailable':
      return err.message; // the function's own wording, e.g. "Your free scans for this week are used up..."
    case 'functions/not-found':
      return 'Free scans are not set up on this site yet.';
    case 'functions/unauthenticated':
      return 'Free scans need you signed in with Google (Settings), from the RecipeSave7 app itself.';
    case 'functions/deadline-exceeded':
      return 'The free scan took too long. Read the card again.';
    case 'functions/internal':
      // A gateway timeout or crash reaches the app as a bare "internal".
      return err.message && err.message !== 'internal'
        ? err.message
        : 'The free scan failed on the server (it may have taken too long). Read the card again.';
    default:
      return `The free scan did not work (${err.message}).`;
  }
}
