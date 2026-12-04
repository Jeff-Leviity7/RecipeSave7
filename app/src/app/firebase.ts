import { Injectable, isDevMode } from '@angular/core';
import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import { ReCaptchaEnterpriseProvider, initializeAppCheck } from 'firebase/app-check';
import { Functions, getFunctions } from 'firebase/functions';
import { environment } from '../environments/environment';

/** Lazily creates the Firebase app once the web config has been filled in. */
@Injectable({ providedIn: 'root' })
export class FirebaseService {
  private app?: FirebaseApp;
  private fns?: Functions;

  get configured(): boolean {
    return !!environment.firebase.projectId;
  }

  get firebaseApp(): FirebaseApp {
    if (!this.configured) {
      throw new Error('Fill in src/environments/environment.ts with your Firebase web config.');
    }
    if (!this.app) {
      this.app = getApps()[0] ?? initializeApp(environment.firebase);
      this.startAppCheck(this.app);
    }
    return this.app;
  }

  get functions(): Functions {
    this.fns ??= getFunctions(this.firebaseApp, environment.functionsRegion);
    return this.fns;
  }

  /**
   * App Check proves calls to the free-scan function come from this app, not a script.
   * On localhost (ng serve) it uses a debug token: the browser console prints it once, and it
   * has to be added under Firebase console > App Check > Apps > Manage debug tokens.
   */
  private startAppCheck(app: FirebaseApp): void {
    if (!environment.appCheckSiteKey) return;
    if (isDevMode()) (self as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(environment.appCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }
}
