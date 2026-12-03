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

interface StoredToken {
  uid: string;
  token: string;
  expiresAt: number;
}

/**
 * Google sign-in through Firebase Auth, asking for Drive access at the same time.
 * Firebase keeps the user signed in; the Drive access token is separate and lasts an hour,
 * after which the next Drive call asks Google for a new one (usually a popup that closes itself).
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

  private provider(): GoogleAuthProvider {
    const p = new GoogleAuthProvider();
    p.addScope(DRIVE_SCOPE);
    p.setCustomParameters({ prompt: 'select_account' });
    return p;
  }

  async signIn(): Promise<void> {
    const result = await signInWithPopup(this.requireAuth(), this.provider());
    this.keepToken(result.user.uid, GoogleAuthProvider.credentialFromResult(result)?.accessToken);
  }

  async signOut(): Promise<void> {
    this.clearToken();
    if (this.auth) await signOut(this.auth);
  }

  /** A valid Drive access token, asking Google again if the last one has expired. */
  async driveToken(forceRefresh = false): Promise<string> {
    const user = this.user();
    if (!user) throw new Error('Sign in with Google first.');
    if (!forceRefresh && this.stored && this.stored.uid === user.uid && this.stored.expiresAt > Date.now()) {
      return this.stored.token;
    }
    const result = await reauthenticateWithPopup(user, this.provider());
    const token = GoogleAuthProvider.credentialFromResult(result)?.accessToken;
    this.keepToken(user.uid, token);
    if (!token) throw new Error('Google did not grant Drive access. Sign in again and allow Drive.');
    return token;
  }

  private requireAuth(): Auth {
    if (!this.auth) throw new Error('Firebase is not configured.');
    return this.auth;
  }

  private keepToken(uid: string, token: string | undefined): void {
    if (!token) return;
    this.stored = { uid, token, expiresAt: Date.now() + TOKEN_LIFETIME_MS };
    try {
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify(this.stored));
    } catch {
      // Without storage the token lasts for this page only.
    }
  }

  private clearToken(): void {
    this.stored = null;
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // Nothing stored.
    }
  }

  private loadToken(): StoredToken | null {
    try {
      const raw = sessionStorage.getItem(TOKEN_KEY);
      return raw ? (JSON.parse(raw) as StoredToken) : null;
    } catch {
      return null;
    }
  }
}
