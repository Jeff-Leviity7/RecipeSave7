import { Injectable, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { libraryCache } from './library-cache';
import { DocFile, LibraryEntry, buildEntries } from './library-index';
import {
  DATA_FOLDER,
  DriveService,
  ORIGINALS_FOLDER,
  RecipeDataFile,
  shrinkImage,
} from './drive.service';

const FOLDER = 'application/vnd.google-apps.folder';
const DOC = 'application/vnd.google-apps.document';
const PARALLEL = 6;

interface CachedData {
  modifiedTime: string;
  data: RecipeDataFile;
}

/**
 * The recipes in the library folder, read from Drive: the Docs in each type folder, joined with
 * their _Data files. Works with the drive.file permission because the app made every file it reads.
 */
@Injectable({ providedIn: 'root' })
export class LibraryService {
  private readonly drive = inject(DriveService);
  private readonly auth = inject(AuthService);

  readonly entries = signal<LibraryEntry[]>([]);
  /** The library the entries belong to. */
  readonly libraryId = signal('');
  readonly loading = signal(false);
  readonly error = signal('');
  /** When the entries were last read from Drive (empty while showing the cached copy). */
  readonly refreshedAt = signal('');
  /** Photo id to thumbnail URL. */
  readonly thumbs = signal<Map<string, string>>(new Map());

  private fallbackThumbs = new Set<string>();

  /** Shows the copy kept on this device straight away, if it is for this library. */
  async showCached(libraryId: string): Promise<void> {
    if (this.libraryId() === libraryId && this.entries().length) return;
    const cached = await libraryCache.get<LibraryEntry[]>(`index:${libraryId}`);
    this.libraryId.set(libraryId);
    this.entries.set(cached ?? []);
    this.refreshedAt.set('');
    this.thumbs.set(new Map());
  }

  /** Reads the library from Drive. Call from a click when the Drive token may have expired. */
  async refresh(libraryId: string): Promise<void> {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set('');
    try {
      await this.auth.driveToken();
      const folders = await this.drive.list<{ id: string; name: string }>(
        `'${libraryId}' in parents and mimeType = '${FOLDER}' and trashed = false`,
        'id,name',
      );
      const typeFolders = new Map(
        folders
          .filter((f) => !f.name.startsWith('_'))
          .map((f) => [f.id, f.name]),
      );
      const dataFolder = folders.find((f) => f.name === DATA_FOLDER);
      const originalsFolder = folders.find((f) => f.name === ORIGINALS_FOLDER);

      const [docs, dataFiles, originals] = await Promise.all([
        this.docsIn([...typeFolders.keys()]),
        dataFolder
          ? this.drive.list<{
              id: string;
              modifiedTime: string;
              appProperties?: { docId?: string };
            }>(
              `'${dataFolder.id}' in parents and trashed = false`,
              'id,modifiedTime,appProperties',
            )
          : [],
        originalsFolder
          ? this.drive.list<{ id: string; thumbnailLink?: string }>(
              `'${originalsFolder.id}' in parents and trashed = false`,
              'id,thumbnailLink',
            )
          : [],
      ]);

      const dataByDocId = await this.readData(dataFiles);
      const entries = buildEntries(docs, typeFolders, dataByDocId);
      const thumbs = new Map<string, string>();
      for (const o of originals)
        if (o.thumbnailLink)
          thumbs.set(o.id, o.thumbnailLink.replace(/=s\d+$/, '=s400'));

      this.libraryId.set(libraryId);
      this.entries.set(entries);
      this.thumbs.set(thumbs);
      this.fallbackThumbs.clear();
      this.refreshedAt.set(new Date().toISOString());
      await libraryCache.put(`index:${libraryId}`, entries);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * When Drive's thumbnail link fails to load (it can for a while after upload), makes one from
   * the original photo instead and keeps it on this device.
   */
  async thumbFailed(photoId: string): Promise<void> {
    if (!photoId || this.fallbackThumbs.has(photoId)) return;
    this.fallbackThumbs.add(photoId);
    try {
      let blob = await libraryCache.get<Blob>(`thumb:${photoId}`);
      if (!blob) {
        if (!this.auth.hasDriveToken()) return;
        blob = await shrinkImage(await this.drive.download(photoId), 400);
        await libraryCache.put(`thumb:${photoId}`, blob);
      }
      const url = URL.createObjectURL(blob);
      this.thumbs.update((m) => new Map(m).set(photoId, url));
    } catch {
      // No thumbnail; the card shows its placeholder.
      this.thumbs.update((m) => {
        const next = new Map(m);
        next.delete(photoId);
        return next;
      });
    }
  }

  /** Google Docs directly inside any of the folders (a few folders per query, to keep it short). */
  private async docsIn(folderIds: string[]): Promise<DocFile[]> {
    const groups: string[][] = [];
    for (let i = 0; i < folderIds.length; i += 20)
      groups.push(folderIds.slice(i, i + 20));
    const lists = await Promise.all(
      groups.map((g) =>
        this.drive.list<DocFile>(
          `(${g.map((id) => `'${id}' in parents`).join(' or ')}) and mimeType = '${DOC}' and trashed = false`,
          'id,name,parents,webViewLink,createdTime,description',
        ),
      ),
    );
    return lists.flat();
  }

  /** Each data file's contents, from this device when unchanged since last time. */
  private async readData(
    files: {
      id: string;
      modifiedTime: string;
      appProperties?: { docId?: string };
    }[],
  ): Promise<Map<string, RecipeDataFile>> {
    const byDocId = new Map<string, RecipeDataFile>();
    const queue = [...files];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const key = `data:${f.id}`;
        const cached = await libraryCache.get<CachedData>(key);
        let data =
          cached?.modifiedTime === f.modifiedTime ? cached.data : undefined;
        if (!data) {
          try {
            data = JSON.parse(
              await (await this.drive.download(f.id)).text(),
            ) as RecipeDataFile;
            await libraryCache.put(key, {
              modifiedTime: f.modifiedTime,
              data,
            } satisfies CachedData);
          } catch {
            continue; // An unreadable data file just means that recipe shows without ingredients.
          }
        }
        if (data?.docId && data.recipe) byDocId.set(data.docId, data);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return byDocId;
  }
}
