// Free scans: reads a recipe with Gemini on the host's key until the user reaches their weekly
// dollar limit, or all users together reach the monthly total.
//
// Firestore layout (only this function writes it; clients have no access, see firestore.rules):
//   config/freeScans                       { enabled, perUserWeeklyUsd, monthlyTotalUsd, model, inputPricePerMTok, outputPricePerMTok }
//   freeScanUsers/{uid}/weeks/{YYYY-Www}   { spentUsd, scans, updatedAt }   ISO week, starts Monday 00:00 UTC
//   freeScanMonths/{YYYY-MM}               { spentUsd, scans, updatedAt }   all users together
//
// Starting values (Jeff, 2026-11-25): perUserWeeklyUsd 10, monthlyTotalUsd 200.
// The config can be changed in the Firebase console without a release.
// The app calls this first for every scan; when it says the limit is reached, the app uses the
// user's own Gemini key (Settings) if there is one.
//
// App Check: on by default. To try the function before App Check is set up, put
// ENFORCE_APP_CHECK=false in functions/.env and deploy again.

import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { defineBoolean, defineSecret } from 'firebase-functions/params';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { DEFAULT_RECIPE_TYPES, RECIPE_PROMPT, recipeSchema } from './recipe-schema';

initializeApp();
const db = getFirestore();
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
const ENFORCE_APP_CHECK = defineBoolean('ENFORCE_APP_CHECK', { default: true });

interface FreeScanConfig {
  enabled: boolean;
  perUserWeeklyUsd: number;
  monthlyTotalUsd: number;
  model: string;
  /** Tried when `model` is overloaded or too slow. Optional; defaults to FALLBACK_MODEL. */
  fallbackModel?: string;
  inputPricePerMTok: number;
  outputPricePerMTok: number;
}

interface ScanRequest {
  images: { mimeType: string; base64: string }[];
  /** The user's recipe type list (Settings), so Gemini suggests one of their own folders. */
  types?: string[];
}

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_RECIPE_TYPES = 60;
/** Per-attempt time limits; together they stay inside the function's 300 s. */
const ATTEMPT_TIMEOUTS_MS = [75_000, 90_000, 90_000];
/** The previous Gemini Flash, same price; used when the main model is overloaded or slow. */
const FALLBACK_MODEL = 'gemini-3.6-flash';
const MAX_OUTPUT_TOKENS = 8192;
const MAX_TYPE_LENGTH = 60;

export const freeScan = onCall(
  {
    secrets: [GEMINI_API_KEY],
    // App Check is checked in the handler instead, so the ENFORCE_APP_CHECK param is read at run time.
    enforceAppCheck: false,
    // Anyone may reach the URL (sign-in and App Check are checked inside). Set on every deploy, so a
    // half-finished first deploy cannot leave the service private, which the browser reports as a CORS error.
    invoker: 'public',
    memory: '512MiB',
    // Room for a slow Gemini answer plus two retries; the app waits a little longer than this.
    timeoutSeconds: 300,
    maxInstances: 5,
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in to use free scans.');
    if (ENFORCE_APP_CHECK.value() && !request.app) {
      throw new HttpsError('unauthenticated', 'Free scans only work from the RecipeSave7 app.');
    }

    const images = validate(request.data as ScanRequest);
    const types = recipeTypes(request.data as ScanRequest);
    const config = await loadConfig();
    const now = new Date();
    const month = now.toISOString().slice(0, 7);
    const userRef = db.doc(`freeScanUsers/${uid}/weeks/${isoWeekId(now)}`);
    const monthRef = db.doc(`freeScanMonths/${month}`);

    // Check limits before spending. A few scans running at the same moment can each pass this check,
    // so the overrun is at most a few cents; the totals below are still exact.
    const [userSnap, monthSnap] = await firestore('reading the spend totals', () => db.getAll(userRef, monthRef));
    const userSpent = userSnap.get('spentUsd') ?? 0;
    const monthSpent = monthSnap.get('spentUsd') ?? 0;
    if (userSpent >= config.perUserWeeklyUsd) {
      throw new HttpsError(
        'resource-exhausted',
        'Your free scans for this week are used up. They start again on Monday, or you can add your own Gemini key in Settings.',
        { reason: 'weekly-limit', resetsAt: nextMondayUtc(now).toISOString() },
      );
    }
    if (monthSpent >= config.monthlyTotalUsd) {
      throw new HttpsError('resource-exhausted', 'Free scans are paused until next month. You can add your own Gemini key in Settings.', {
        reason: 'monthly-limit',
      });
    }

    const started = Date.now();
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const { response, model } = await gemini(modelsToTry(config), (model, abortSignal) => ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [...images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })), { text: RECIPE_PROMPT }],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: recipeSchema(types),
        // Copying a card needs little reasoning; low thinking is much faster and cheaper.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        // A card is a few hundred tokens of JSON; a cap stops a runaway answer from taking minutes.
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        // Stops a slow attempt from this side, so the next model can be tried in time.
        abortSignal,
      },
    }));

    const meta = response.usageMetadata ?? {};
    const inputTokens = meta.promptTokenCount ?? 0;
    const outputTokens = (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0);
    const costUsd = (inputTokens * config.inputPricePerMTok + outputTokens * config.outputPricePerMTok) / 1e6;
    const finishReason = response.candidates?.[0]?.finishReason;
    logger.info('freeScan read', {
      model,
      finishReason,
      ms: Date.now() - started,
      photos: images.length,
      inputTokens,
      outputTokens,
      costUsd,
    });

    const add = { spentUsd: FieldValue.increment(costUsd), scans: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() };
    await firestore('adding to the spend totals', () =>
      Promise.all([userRef.set(add, { merge: true }), monthRef.set(add, { merge: true })]),
    );

    let recipe: unknown;
    try {
      recipe = JSON.parse(response.text ?? '');
    } catch {
      logger.error('Gemini returned text that is not JSON', { text: response.text?.slice(0, 500) });
      throw new HttpsError('internal', 'The reader returned something that was not a recipe. Try the photo again.');
    }
    logger.info('freeScan photoCrops', { photoCrops: (recipe as { photoCrops?: unknown } | null)?.photoCrops ?? null });
    return {
      recipe,
      costUsd,
      remainingThisWeekUsd: Math.max(0, config.perUserWeeklyUsd - userSpent - costUsd),
    };
  },
);

async function loadConfig(): Promise<FreeScanConfig> {
  const snap = await firestore('reading config/freeScans', () => db.doc('config/freeScans').get());
  const c = snap.data() as Partial<FreeScanConfig> | undefined;
  if (
    !c?.enabled ||
    typeof c.perUserWeeklyUsd !== 'number' ||
    typeof c.monthlyTotalUsd !== 'number' ||
    !c.model ||
    typeof c.inputPricePerMTok !== 'number' ||
    typeof c.outputPricePerMTok !== 'number'
  ) {
    logger.error('config/freeScans is missing, turned off, or has a field of the wrong type (numbers must be Number, not String)', {
      exists: snap.exists,
      config: c ?? null,
    });
    throw new HttpsError('failed-precondition', 'Free scans are not available right now. You can add your own Gemini key in Settings.', {
      reason: 'disabled',
    });
  }
  return c as FreeScanConfig;
}

/** Runs a Firestore call; on failure logs the real error and tells the app plainly. */
async function firestore<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    // Code 5 NOT_FOUND here usually means the Firestore database has not been created yet.
    logger.error(`Firestore failed while ${what}`, err);
    throw new HttpsError('failed-precondition', 'Free scans are not set up on the server yet. You can add your own Gemini key in Settings.', {
      reason: 'firestore',
    });
  }
}

/** Calls Gemini; on failure logs Google's message (bad key, unknown model, quota) and tells the app plainly. */
/** Main model, then the fallback, then the main model once more. */
function modelsToTry(config: FreeScanConfig): string[] {
  const fallback = config.fallbackModel || FALLBACK_MODEL;
  return fallback === config.model ? [config.model, config.model, config.model] : [config.model, fallback, config.model];
}

/**
 * Calls Gemini, moving on to the next model when one is overloaded (500, 503), past its deadline (504)
 * or slower than its time limit. Other errors (bad key, bad request) stop at once.
 */
async function gemini<T>(
  models: string[],
  call: (model: string, abortSignal: AbortSignal) => Promise<T>,
): Promise<{ response: T; model: string }> {
  let last: { model: string; status?: number; err: unknown } | undefined;
  for (const [i, model] of models.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    const started = Date.now();
    try {
      return { response: await call(model, AbortSignal.timeout(ATTEMPT_TIMEOUTS_MS[i])), model };
    } catch (err) {
      const status = (err as { status?: number })?.status;
      const slow = isTimeout(err);
      logger.warn(`Gemini attempt ${i + 1} failed (model ${model}, ${slow ? 'too slow' : `status ${status ?? 'unknown'}`}, ${Date.now() - started} ms)`, {
        message: (err as Error)?.message,
      });
      last = { model, status, err };
      if (!slow && status !== 500 && status !== 503 && status !== 504) break;
    }
  }
  if (last && isTimeout(last.err)) {
    throw new HttpsError('deadline-exceeded', 'Gemini is very slow right now. Read the card again in a few minutes.', { reason: 'gemini-timeout' });
  }
  return geminiFailed(last?.model ?? models[0], last?.status, last?.err);
}

function isTimeout(err: unknown): boolean {
  const e = err as { name?: string; message?: string };
  return e?.name === 'AbortError' || e?.name === 'TimeoutError' || /aborted|timed? ?out/i.test(e?.message ?? '');
}

function geminiFailed(model: string, status: number | undefined, err: unknown): never {
  logger.error(`Gemini call failed (model ${model}, status ${status ?? 'unknown'})`, err);
  if (status === 429) {
    throw new HttpsError('resource-exhausted', 'The free reader is busy. Wait a minute and read the card again.', { reason: 'gemini-rate' });
  }
  const message =
    status === 503 || status === 500 || status === 504
      ? 'Gemini is overloaded right now. Read the card again in a few minutes.'
      : `The free reader is not working right now (Gemini error ${status ?? 'unknown'}).`;
  throw new HttpsError('unavailable', message, { reason: 'gemini', status: status ?? null });
}

/** ISO 8601 week id such as "2026-W48". Weeks start on Monday (UTC). */
export function isoWeekId(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7; // Monday 1 ... Sunday 7
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of this week decides the year
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function nextMondayUtc(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 8 - day);
  return d;
}

/** The user's type list, cleaned; the built-in list if none was sent. */
function recipeTypes(data: ScanRequest | undefined): string[] {
  const raw = Array.isArray(data?.types) ? data.types : [];
  const types = raw
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim().slice(0, MAX_TYPE_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_RECIPE_TYPES);
  return types.length ? [...new Set(types)] : DEFAULT_RECIPE_TYPES;
}

function validate(data: ScanRequest | undefined): ScanRequest['images'] {
  const images = data?.images;
  if (!Array.isArray(images) || images.length === 0 || images.length > MAX_IMAGES) {
    throw new HttpsError('invalid-argument', `Send 1 to ${MAX_IMAGES} photos.`);
  }
  for (const img of images) {
    if (!ALLOWED_TYPES.has(img?.mimeType) || typeof img.base64 !== 'string') {
      throw new HttpsError('invalid-argument', 'Photos must be JPEG, PNG or WebP.');
    }
    if ((img.base64.length * 3) / 4 > MAX_IMAGE_BYTES) {
      throw new HttpsError('invalid-argument', 'A photo is too large. Shrink it before sending.');
    }
  }
  return images;
}
