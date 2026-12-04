// Firebase web config for the RecipeSave7 Firebase project (recipesave-c6973).
// Copy the values from Firebase console > Project settings > Your apps > Web app.
// These values are not secrets: Firebase web config is public by design.
// Access is controlled by Firebase Auth, App Check and security rules.
export const environment = {
  firebase: {
    apiKey: 'AIzaSyA1udDmUe_ukFnmj-FhKn4UGap7vG2gIiU',
    authDomain: 'recipesave-c6973.firebaseapp.com',
    projectId: 'recipesave-c6973',
    storageBucket: 'recipesave-c6973.firebasestorage.app',
    messagingSenderId: '501291919688',
    appId: '1:501291919688:web:09e3d374caa86601c42b7d',
    // Used only if Google Analytics is added later; the app does not load it now.
    measurementId: 'G-HETH3C6CKB',
  },
  // Region of the free-scan Cloud Function.
  functionsRegion: 'us-central1',
  // reCAPTCHA Enterprise site key for App Check (Firebase console > App Check > Apps > web app).
  // Empty: App Check is off and the free-scan function must run with ENFORCE_APP_CHECK=false.
  appCheckSiteKey: '',
  // Gemini model used when a scan runs on the user's own key. The free-scan model is set in
  // Firestore config/freeScans instead, so it can change without a release.
  geminiModel: 'gemini-3.8-flash',
};
