import { Injectable, inject } from '@angular/core';
import { environment } from '../environments/environment';
import { AuthService } from './auth.service';
import { RecipeToSave } from './recipe';
import { allLabels, infoLine, recipeDocHtml, safeFileName } from './recipe-doc';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const DOC = 'application/vnd.google-apps.document';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
// Every call also works in shared drives, so a family library can live in one.
const ALL_DRIVES = 'supportsAllDrives=true';

export const ORIGINALS_FOLDER = '_Originals';
export const DATA_FOLDER = '_Data';

export interface DriveFolder {
  id: string;
  name: string;
}

export interface SavedRecipe {
  docId: string;
  docUrl: string;
  dataFileId: string;
  originalIds: string[];
  shortcutIds: string[];
}

/** The recipe's data file in _Data: everything needed to export it later without reading the Doc. */
export interface RecipeDataFile {
  format: 'recipesave7/1';
  savedAt: string;
  docId: string;
  originalIds: string[];
  types: string[];
  labels: string[];
  source: string;
  recipe: RecipeToSave['recipe'];
}

/**
 * Google Drive and Docs calls, made straight from the browser with the drive.file permission:
 * the app sees only the library folder the user picks and the files it creates there.
 */
@Injectable({ providedIn: 'root' })
export class DriveService {
  private readonly auth = inject(AuthService);
  private pickerReady?: Promise<void>;

  // ---------- Library folder ----------

  /** Opens Google's folder picker. Picking a folder is what grants the app access to it. */
  async pickFolder(): Promise<DriveFolder | null> {
    const token = await this.auth.driveToken();
    await this.loadPicker();
    const g = (window as any).google;
    const myDrive = new g.picker.DocsView(g.picker.ViewId.FOLDERS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMimeTypes(FOLDER)
      .setOwnedByMe(true);
    const shared = new g.picker.DocsView(g.picker.ViewId.FOLDERS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMimeTypes(FOLDER)
      .setOwnedByMe(false);
    const drives = new g.picker.DocsView(g.picker.ViewId.FOLDERS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMimeTypes(FOLDER)
      .setEnableDrives(true);

    return new Promise((resolve) => {
      new g.picker.PickerBuilder()
        .setTitle('Choose your recipe library folder')
        .addView(myDrive)
        .addView(shared)
        .addView(drives)
        .enableFeature(g.picker.Feature.SUPPORT_DRIVES)
        .setOAuthToken(token)
        .setDeveloperKey(environment.firebase.apiKey)
        .setAppId(environment.firebase.messagingSenderId)
        .setCallback((data: any) => {
          if (data.action === g.picker.Action.PICKED) resolve({ id: data.docs[0].id, name: data.docs[0].name });
          else if (data.action === g.picker.Action.CANCEL) resolve(null);
        })
        .build()
        .setVisible(true);
    });
  }

  private loadPicker(): Promise<void> {
    this.pickerReady ??= new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://apis.google.com/js/api.js';
      s.async = true;
      s.onload = () => (window as any).gapi.load('picker', { callback: resolve, onerror: reject });
      s.onerror = () => reject(new Error('Could not load the Google folder picker.'));
      document.head.appendChild(s);
    }).catch((err) => {
      this.pickerReady = undefined;
      throw err;
    });
    return this.pickerReady;
  }

  /** Finds a folder by name directly inside `parentId`, creating it if needed. */
  async folder(name: string, parentId: string): Promise<string> {
    const q = `'${parentId}' in parents and name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType = '${FOLDER}' and trashed = false`;
    const found = await this.call<{ files: { id: string }[] }>(
      `${DRIVE}/files?${ALL_DRIVES}&includeItemsFromAllDrives=true&fields=files(id)&q=${encodeURIComponent(q)}`,
    );
    if (found.files.length) return found.files[0].id;
    const made = await this.call<{ id: string }>(`${DRIVE}/files?${ALL_DRIVES}&fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }),
    });
    return made.id;
  }

  // ---------- Saving a recipe ----------

  /**
   * Files one approved recipe in the library:
   *   <library>/<first type>/<title>          the editable Google Doc, photos at the end
   *   <library>/<other types>/<title>          Drive shortcuts to that Doc
   *   <library>/_Originals/<title> 1.jpg ...   full-size photos
   *   <library>/_Data/<title>.json             the recipe data, for exports
   */
  /** Makes sure there is a Drive token, asking Google for one if needed (call during a click). */
  async ready(): Promise<void> {
    await this.auth.driveToken();
  }

  async saveRecipe(libraryId: string, item: RecipeToSave): Promise<SavedRecipe> {
    await this.auth.driveToken(); // ask for a fresh token now, while the click still counts as a user action
    const types = item.types.length ? item.types : ['Other'];
    const labels = allLabels(item.labels, item.source);
    const title = safeFileName(item.recipe.title);
    const info = infoLine(types, labels, item.source);

    const [typeFolderIds, originalsId, dataId] = await Promise.all([
      Promise.all(types.map((t) => this.folder(t, libraryId))),
      this.folder(ORIGINALS_FOLDER, libraryId),
      this.folder(DATA_FOLDER, libraryId),
    ]);

    const originalIds: string[] = [];
    for (const [i, photo] of item.photos.entries()) {
      const ext = photo.type === 'image/png' ? 'png' : photo.type === 'image/webp' ? 'webp' : 'jpg';
      const name = item.photos.length > 1 ? `${title} ${i + 1}.${ext}` : `${title}.${ext}`;
      const up = await this.upload({ name, parents: [originalsId], description: info }, photo);
      originalIds.push(up.id);
    }

    const dataUris = await Promise.all(item.photos.map(async (p) => blobToDataUri(await shrinkImage(p, 1400))));
    const html = recipeDocHtml(item.recipe, info, dataUris);
    const doc = await this.upload(
      { name: title, mimeType: DOC, parents: [typeFolderIds[0]], description: info },
      new Blob([html], { type: 'text/html' }),
      'id,webViewLink',
    );

    const shortcutIds: string[] = [];
    for (const folderId of typeFolderIds.slice(1)) {
      const s = await this.call<{ id: string }>(`${DRIVE}/files?${ALL_DRIVES}&fields=id`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: title, mimeType: SHORTCUT, parents: [folderId], shortcutDetails: { targetId: doc.id } }),
      });
      shortcutIds.push(s.id);
    }

    const data: RecipeDataFile = {
      format: 'recipesave7/1',
      savedAt: new Date().toISOString(),
      docId: doc.id,
      originalIds,
      types,
      labels,
      source: item.source,
      recipe: item.recipe,
    };
    const dataFile = await this.upload(
      { name: `${title}.json`, parents: [dataId], description: info, appProperties: { docId: doc.id } },
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );

    return { docId: doc.id, docUrl: doc.webViewLink!, dataFileId: dataFile.id, originalIds, shortcutIds };
  }

  /** Counts the images in a Doc, to confirm the photos survived the conversion. */
  async countDocImages(docId: string): Promise<number> {
    const doc = await this.call<{ inlineObjects?: Record<string, unknown> }>(
      `https://docs.googleapis.com/v1/documents/${docId}?fields=inlineObjects`,
    );
    return Object.keys(doc.inlineObjects ?? {}).length;
  }

  // ---------- Reading the library ----------

  /** Every file matching a Drive search, following pages. `fields` names the file fields wanted. */
  async list<T>(q: string, fields: string): Promise<T[]> {
    const out: T[] = [];
    let pageToken = '';
    do {
      const page = await this.call<{ files: T[]; nextPageToken?: string }>(
        `${DRIVE}/files?${ALL_DRIVES}&includeItemsFromAllDrives=true&corpora=allDrives&pageSize=1000` +
          `&fields=nextPageToken,files(${fields})&q=${encodeURIComponent(q)}` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
      );
      out.push(...page.files);
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return out;
  }

  /** A file's contents. */
  async download(fileId: string): Promise<Blob> {
    const token = await this.auth.driveToken();
    let res = await fetch(`${DRIVE}/files/${fileId}?alt=media&${ALL_DRIVES}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      const fresh = await this.auth.driveToken(true);
      res = await fetch(`${DRIVE}/files/${fileId}?alt=media&${ALL_DRIVES}`, { headers: { Authorization: `Bearer ${fresh}` } });
    }
    if (!res.ok) throw new Error(`Google Drive said ${res.status}: ${await res.text()}`);
    return res.blob();
  }

  // ---------- Plumbing ----------

  private async upload(metadata: object, body: Blob, fields = 'id'): Promise<{ id: string; webViewLink?: string }> {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', body);
    return this.call(`${UPLOAD}/files?uploadType=multipart&${ALL_DRIVES}&fields=${fields}`, { method: 'POST', body: form });
  }

  /** fetch with the Drive token; on 401 gets a fresh token once and retries. */
  private async call<T>(url: string, init: RequestInit = {}, retried = false): Promise<T> {
    const token = await this.auth.driveToken(retried);
    const res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
    if (res.status === 401 && !retried) return this.call<T>(url, init, true);
    if (!res.ok) throw new Error(`Google Drive said ${res.status}: ${await res.text()}`);
    return (res.status === 204 ? null : await res.json()) as T;
  }
}

/** Shrinks a photo to fit a Doc page, turned upright, as JPEG. */
export async function shrinkImage(file: Blob, maxSide: number): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not shrink the photo.'))), 'image/jpeg', 0.82),
  );
}

export function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
