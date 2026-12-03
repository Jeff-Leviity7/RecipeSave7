import { Component, computed, inject, signal } from '@angular/core';
import { AuthService } from '../auth.service';
import { DriveService } from '../drive.service';
import { FirebaseService } from '../firebase';
import { emptyRecipe } from '../recipe';
import { SettingsService } from '../settings.service';

const SAMPLE_RECIPE = {
  ...emptyRecipe(),
  title: 'RecipeSave7 test recipe',
  yield: '1 test',
  ingredients: ['1 cup flour', '[Glaze]', '2 Tbsp. lemon juice'],
  instructions: ['Mix.', 'Bake at 350° for 30 min.'],
  notes: 'Made by the Settings test. Delete it whenever you like.',
};

@Component({
  selector: 'app-settings',
  template: `
    <h1>Settings</h1>

    <section>
      <h2>Google account</h2>
      @if (!firebase.configured) {
        <p class="error">Firebase is not configured in this build.</p>
      } @else if (!auth.ready()) {
        <p class="muted">Checking sign-in…</p>
      } @else if (auth.user(); as user) {
        <p>Signed in as {{ user.email }}. <button type="button" (click)="signOut()">Sign out</button></p>
      } @else {
        <p class="muted">RecipeSave7 saves recipes to your Google Drive. It can see only the library folder you pick and the files it makes.</p>
        <button type="button" (click)="signIn()">Sign in with Google</button>
      }
    </section>

    <section>
      <h2>Library folder</h2>
      <p>
        @if (settings().libraryFolderName) {
          {{ settings().libraryFolderName }}
        } @else {
          <span class="muted">Not chosen yet.</span>
        }
      </p>
      <p class="muted">A folder in your Drive, or one shared with family. RecipeSave7 makes a folder for each recipe type inside it.</p>
      <button type="button" [disabled]="!auth.user() || busy()" (click)="pickFolder()">
        {{ settings().libraryFolderId ? 'Change folder' : 'Choose folder' }}
      </button>
    </section>

    <section>
      <h2>Test saving</h2>
      <p class="muted">Saves a sample recipe, with any photos you choose, to check that Drive works.</p>
      <label>Photos (optional) <input type="file" accept="image/*" multiple (change)="testPhotos = $any($event.target).files" /></label>
      <p>
        <button type="button" [disabled]="!auth.user() || !settings().libraryFolderId || busy()" (click)="testSave()">Save test recipe</button>
      </p>
    </section>

    @if (message(); as m) {
      <p [class.error]="m.error" class="message" role="status">
        {{ m.text }}
        @if (m.link) {
          <a [href]="m.link" target="_blank" rel="noopener">Open it</a>
        }
      </p>
    }

    <section>
      <h2>Gemini key</h2>
      <p class="muted">Used after your free scans for the week run out. It stays on this device and is sent only to Google.</p>
      <label>
        Key
        <input type="password" autocomplete="off" [value]="settings().geminiApiKey" (change)="setKey($any($event.target).value)" />
      </label>
    </section>

    <section>
      <h2>Default labels</h2>
      <p class="muted">Added to every recipe you save, one per line. You can change them per recipe.</p>
      <textarea rows="3" [value]="labelsText()" (change)="setLabels($any($event.target).value)"></textarea>
    </section>

    <section>
      <h2>Recipe types</h2>
      <p class="muted">One Drive folder per type, made when first used. One per line.</p>
      <textarea rows="12" [value]="typesText()" (change)="setTypes($any($event.target).value)"></textarea>
    </section>
  `,
  styles: `
    section { margin-block: 1.5rem; }
    label { display: grid; gap: 0.25rem; max-width: 28rem; }
    input[type='password'], textarea { font: inherit; padding: 0.5rem; width: 100%; max-width: 28rem; box-sizing: border-box; }
    button { font: inherit; padding: 0.5rem 0.9rem; }
    .muted { color: var(--muted); }
    .error { color: var(--error, #a1260d); }
    .message { padding: 0.75rem; border: 1px solid var(--line); border-radius: 6px; }
  `,
})
export class SettingsPage {
  private readonly store = inject(SettingsService);
  private readonly drive = inject(DriveService);
  protected readonly auth = inject(AuthService);
  protected readonly firebase = inject(FirebaseService);
  protected readonly settings = this.store.settings;
  protected readonly typesText = computed(() => this.settings().recipeTypes.join('\n'));
  protected readonly labelsText = computed(() => this.settings().defaultLabels.join('\n'));
  protected readonly busy = signal(false);
  protected readonly message = signal<{ text: string; error?: boolean; link?: string } | null>(null);
  protected testPhotos: FileList | null = null;

  protected signIn = () => this.run(() => this.auth.signIn());
  protected signOut = () => this.run(() => this.auth.signOut());

  protected pickFolder = () =>
    this.run(async () => {
      const folder = await this.drive.pickFolder();
      if (folder) {
        this.store.update({ libraryFolderId: folder.id, libraryFolderName: folder.name });
        this.message.set({ text: `Library folder set to ${folder.name}.` });
      }
    });

  protected testSave = () =>
    this.run(async () => {
      this.message.set({ text: 'Saving…' });
      const photos = Array.from(this.testPhotos ?? []);
      const saved = await this.drive.saveRecipe(this.settings().libraryFolderId, {
        recipe: SAMPLE_RECIPE,
        types: ['Cakes', 'Pastry'],
        labels: this.settings().defaultLabels,
        source: 'Settings test',
        photos,
      });
      const images = await this.drive.countDocImages(saved.docId);
      const ok = images === photos.length;
      this.message.set({
        text: ok
          ? `Saved to Cakes, with a shortcut in Pastry, ${images} photo(s) in the Doc.`
          : `Saved, but the Doc has ${images} of ${photos.length} photos.`,
        error: !ok,
        link: saved.docUrl,
      });
    });

  protected setKey(value: string): void {
    this.store.update({ geminiApiKey: value.trim() });
  }

  protected setTypes(value: string): void {
    this.store.update({ recipeTypes: lines(value) });
  }

  protected setLabels(value: string): void {
    this.store.update({ defaultLabels: lines(value) });
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try {
      await fn();
    } catch (err) {
      this.message.set({ text: friendlyError(err), error: true });
    } finally {
      this.busy.set(false);
    }
  }
}

const lines = (value: string) =>
  value
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);

function friendlyError(err: unknown): string {
  const code = (err as { code?: string })?.code;
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'Sign-in was closed before it finished.';
  if (code === 'auth/popup-blocked') return 'The browser blocked the Google sign-in window. Allow pop-ups for this site and try again.';
  if (code === 'auth/unauthorized-domain') return 'This web address is not allowed to sign in yet (add it under Firebase Authentication > Settings > Authorized domains).';
  return err instanceof Error ? err.message : String(err);
}
