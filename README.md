# RecipeSave7

App to save recipes from cards &amp; books.

RecipeSave7 is a free, open-source web app, mainly for phones, that scans recipe cards and cookbook pages, has Gemini read them, and files each recipe as an editable Google Doc in your own Google Drive, in a folder for its recipe type. Any of those folders can be exported as a RecipeSage import file or as schema.org recipe JSON.

It stores no recipes on its own servers. Every user gets some free scanning each week, paid by the host up to a monthly cap; beyond that, scans use the user's own Gemini key.

## Status

The scan loop works end to end: **Capture** (camera or photos, several photos per card) → Gemini reads the card in the background → **Review** (fix the fields against the photo, pick the type) → **Save to Drive** as a Google Doc in the type's folder, with the original photos. Gemini also finds the card (or the recipe on a book page) in each photo, and the photo is cropped to it before saving; **Adjust crop** on Review fixes a bad crop. Cards wait on the device (IndexedDB) until they are saved. Library and Batches are still placeholders.

Each scan first tries a free scan through the `freeScan` Cloud Function (host's Gemini key, weekly and monthly dollar limits). If that is not possible and the user has put their own Gemini key in Settings, the browser calls Gemini directly with that key.

## Layout

| Folder | What it is |
| --- | --- |
| `spike/` | Milestone 1 experiments: Gemini vs Claude on real cards, creating a Doc in Drive from the browser, and a RecipeSage import file. See [spike/README.md](spike/README.md). |
| `app/` | The Angular PWA (installable web app) that Firebase Hosting serves. |
| `functions/` | The one Cloud Function, `freeScan`: reads a recipe on the host's Gemini key, up to a weekly dollar limit per user and a monthly total for everyone. |
| `firebase.json`, `.firebaserc`, `firestore.rules` | Firebase Hosting, Functions and Firestore settings. Firestore holds only the free-scan config and spend totals; clients cannot read or write it. |

## Running the app

```sh
cd app
npm install
npm start            # http://localhost:4200
npm test
npm run build        # output in app/dist/recipesave/browser
```

The service worker (offline use and "Add to Home Screen") is on only in production builds.

## Firebase setup

1. The Firebase project is `recipesave-c6973` on the Blaze plan (Cloud Functions need it), already set in `.firebaserc`, and its web config is in `app/src/environments/environment.ts`. The app is served from the Hosting site `recipesave7` (https://recipesave7.web.app); create that site under Hosting if it doesn't exist yet. Set a budget alert in Google Cloud Billing.
2. Authentication > Sign-in method: turn on **Google**. Under Authentication > Settings > Authorized domains, add `recipesave7.web.app` (localhost is there already).
3. In Google Cloud console for the same project, enable the **Google Drive API**, **Google Docs API** and **Google Picker API**. If the browser API key (Credentials > "Browser key (auto created by Firebase)") has an API restriction list, add those three to it.
4. Google Auth Platform (OAuth consent screen): add the scope `https://www.googleapis.com/auth/drive.file`, and while the app is in Testing, add yourself and other testers as test users (up to 100).
5. `npm install -g firebase-tools`, then `firebase login`.
6. Store the host's Gemini key as a secret: `firebase functions:secrets:set GEMINI_API_KEY`.
7. App Check, so only the app can use free scans:
   1. In Google Cloud console, enable the **reCAPTCHA Enterprise API** and create a **website** key for `recipesave7.web.app`, `recipesave-c6973.web.app` and `localhost`.
   2. Firebase console > App Check > Apps > the web app > **reCAPTCHA Enterprise**, paste the key, Save.
   3. Put the same site key in `appCheckSiteKey` in `app/src/environments/environment.ts`.
   4. For `ng serve` on localhost the app uses a debug token: open the browser console once, copy the "App Check debug token", and add it under App Check > Apps > Manage debug tokens.

   To try free scans before App Check is set up, create `functions/.env` with `ENFORCE_APP_CHECK=false` and deploy the function. Remove it (or set `true`) before sharing the app.
8. Firestore > Create database (production mode) if there isn't one yet. Then create the document `config/freeScans`:

   | Field | Type | Example |
   | --- | --- | --- |
   | `enabled` | boolean | `true` |
   | `perUserWeeklyUsd` | number | `10` |
   | `monthlyTotalUsd` | number | `200` |
   | `model` | string | `gemini-3.8-flash` |
   | `fallbackModel` | string | `gemini-3.6-flash` (optional; tried when `model` is overloaded or slow) |
   | `inputPricePerMTok` | number | `1.5` |
   | `outputPricePerMTok` | number | `7.5` |

   Each user can spend up to `perUserWeeklyUsd` of free scans per week (ISO weeks, starting Monday 00:00 UTC), and all users together up to `monthlyTotalUsd` per calendar month. The values shown are the starting limits. The prices are Gemini 3.8 Flash's list prices from January 2027 (it is half that until December 31, 2026), so the spend counts run a little high until then. The app's own-key scans use `geminiModel` in `environment.ts`.
9. `npm --prefix functions install` once, then `firebase deploy` (or `firebase deploy --only functions,firestore` to leave Hosting alone). `firebase functions:list` should then show `freeScan` in `us-central1`. Until it does, the app's call to it fails with a CORS error in the browser console, because a function that doesn't exist answers without CORS headers.

Steps 2 to 4 are enough to try Drive saving locally: `cd app && npm start`, open http://localhost:4200/settings, sign in, choose a library folder, and press **Save test recipe**.

To scan locally you also need a reader: either paste your own Gemini key in Settings (from https://aistudio.google.com/apikey), or do steps 6 to 9 for free scans.

## License

GPL-3.0. See [LICENSE](LICENSE).
