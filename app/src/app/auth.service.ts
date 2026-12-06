import { Injectable, inject, signal } from '@angular/core';
import {
  Auth,
  GoogleAuthProvider,
  User,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { FirebaseService } from './firebase';

/** Drive access limited to files and folders the app creates or the user picks. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

const TOKEN_KEY = 'recipesave.driveToken';
// Google access tokens last an hour; refresh a little early.
const TOKEN_LIFETIME_MS = 55 * 60 * 1000;
const EARLY_MS = 5 * 60 * 1000;

interface StoredToken {
  uid: string;
  token: string;
  expiresAt: number;
}

/**
 * Google sign-in through Firebase Auth, asking for Drive access at the same time.
 * Firebase keeps the user signed in; the Drive access token is separate and lasts an hour,
 * after which the next Drive call asks Google for a new one (a popup that closes itself when the
 * browser is still signed in to that Google account). The token is kept in localStorage so new
 * tabs and a reopened PWA can use it until it expires.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly firebase = inject(FirebaseService);
  readonly user = signal<User | null>(null);
  readonly ready = signal(false);
  private auth?: Auth;
  private stored: StoredToken | null = this.loadToken();

  constructor() {
    if (!this.firebase.configured) {
      this.ready.set(true);
      return;
    }
    this.auth = getAuth(this.firebase.firebaseApp);
    onAuthStateChanged(this.auth, (u) => {
      this.user.set(u);
      this.ready.set(true);
      if (!u || this.stored?.uid !== u.uid) this.clearToken();
    });
  }

  /**
   * First sign-in shows Google's account chooser. Renewing the Drive token names the signed-in
   * account instead, so Google can approve it without asking again.
   */
  private provider(email?: string | null): GoogleAuthProvider {
    const p = new GoogleAuthProvider();
    p.addScope(DRIVE_SCOPE);
    p.setCustomParameters(email ? { login_hint: email } : { prompt: 'select_account' });
    return p;
  }

  async signIn(): Promise<void> {
    const result = await signInWithPopup(this.requireAuth(), this.provider());
    this.keepToken(result.user.uid, GoogleAuthProvider.credentialFromResult(result)?.accessToken, expiresIn(result));
  }

  async signOut(): Promise<void> {
    this.clearToken();
    if (this.auth) await signOut(this.auth);
  }

  /** True when a Drive token is kept and still valid, so Drive calls won't need a popup. */
  hasDriveToken(): boolean {
    const user = this.user();
    return !!user && !!this.stored && this.stored.uid === user.uid && this.stored.expiresAt > Date.now();
  }

  /** A valid Drive access token, asking Google again if the last one has expired. */
  async driveToken(forceRefresh = false): Promise<string> {
    const user = this.user();
    if (!user) throw new Error('Sign in with Google first.');
    if (!forceRefresh && this.stored && this.stored.uid === user.uid && this.stored.expiresAt > Date.now()) {
      return this.stored.token;
    }
    console.info(
      `RecipeSave7: asking Google for a new Drive token (${
        forceRefresh ? 'Drive refused the last one' : !this.stored ? 'none kept' : this.stored.uid !== user.uid ? 'other account' : 'expired'
      }).`,
    );
    const result = await reauthenticateWithPopup(user, this.provider(user.email));
    const token = GoogleAuthProvider.credentialFromResult(result)?.accessToken;
    this.keepToken(user.uid, token, expiresIn(result));
    if (!token) throw new Error('Google did not grant Drive access. Sign in again and allow Drive.');
    return token;
  }

  private requireAuth(): Auth {
    if (!this.auth) throw new Error('Firebase is not configured.');
    return this.auth;
  }

  private keepToken(uid: string, token: string | undefined, lifetimeMs = TOKEN_LIFETIME_MS): void {
    if (!token) return;
    this.stored = { uid, token, expiresAt: Date.now() + lifetimeMs };
    try {
      localStorage.setItem(TOKEN_KEY, JSON.stringify(this.stored));
    } catch {
      // Without storage the token lasts for this page only.
    }
  }

  private clearToken(): void {
    this.stored = null;
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Nothing stored.
    }
  }

  private loadToken(): StoredToken | null {
    try {
      sessionStorage.removeItem(TOKEN_KEY); // where earlier builds kept it
      const raw = localStorage.getItem(TOKEN_KEY);
      return raw ? (JSON.parse(raw) as StoredToken) : null;
    } catch {
      return null;
    }
  }
}

/** How long Google says the access token lasts, less a margin; the usual hour if it doesn't say. */
function expiresIn(result: unknown): number {
  const seconds = Number((result as { _tokenResponse?: { oauthExpireIn?: number } })?._tokenResponse?.oauthExpireIn);
  return seconds > 600 ? seconds * 1000 - EARLY_MS : TOKEN_LIFETIME_MS;
}
