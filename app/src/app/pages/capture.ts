import { Component, ElementRef, OnDestroy, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MAX_PHOTOS_PER_CARD, ReaderService } from '../reader.service';
import { ScanService } from '../scan.service';

/**
 * Capture: photos of one card at a time (front, then back if it has writing), then "Read this card".
 * Reading runs in the background, so the next card can be taken straight away.
 */
@Component({
  selector: 'app-capture',
  imports: [RouterLink],
  template: `
    <h1>Capture</h1>

    <label class="source">
      Where are these from?
      <input
        type="text"
        placeholder="e.g. Mom's recipe box"
        [value]="scans.source()"
        (input)="scans.setSource($any($event.target).value)"
      />
    </label>

    <section
      class="camera"
      [class.dragging]="dragging()"
      (dragover)="$event.preventDefault(); dragging.set(true)"
      (dragleave)="dragging.set(false)"
      (drop)="onDrop($event)"
    >
      @if (cameraOn()) {
        <video #video autoplay playsinline muted></video>
        <div class="row">
          <button type="button" class="primary" [disabled]="full()" (click)="snap()">Take photo</button>
          <button type="button" (click)="stopCamera()">Close camera</button>
        </div>
      } @else {
        <p class="muted">Take photos with this device's camera, or add photos you already have. On a computer you can drag them here.</p>
        <div class="row">
          <button type="button" class="primary" (click)="startCamera()">Open camera</button>
          <label class="button">
            Add photos
            <input type="file" accept="image/*" multiple hidden (change)="addFiles($any($event.target))" />
          </label>
        </div>
      }
      @if (cameraError(); as e) {
        <p class="error">{{ e }}</p>
      }
    </section>

    <section>
      <h2>This card</h2>
      @if (photos().length) {
        <ul class="tray">
          @for (p of photos(); track $index; let i = $index) {
            <li>
              <img [src]="scans.photoUrl(p)" alt="Photo {{ i + 1 }}" />
              <button type="button" class="remove" (click)="removePhoto(i)" aria-label="Remove photo {{ i + 1 }}">×</button>
            </li>
          }
        </ul>
        <p class="muted">
          @if (photos().length < max) {
            If the back has writing, take it too.
          }
          Up to {{ max }} photos per recipe.
        </p>
        <div class="row">
          <button type="button" class="primary" (click)="readCard()">Read this card</button>
          @if (photos().length > 1) {
            <button type="button" (click)="readEach()">Each photo is its own card</button>
          }
          <button type="button" (click)="photos.set([])">Clear</button>
        </div>
      } @else {
        <p class="muted">No photos yet.</p>
      }
    </section>

    @if (scans.waiting(); as n) {
      <p class="status" role="status">
        {{ reading() }} reading, {{ n }} waiting in total.
        <a routerLink="/review">Review them</a>
      </p>
    }
    @if (reader.freeLeftUsd() !== null) {
      <p class="muted small">Free scans left this week: about \${{ reader.freeLeftUsd()!.toFixed(2) }}.</p>
    }
  `,
  styles: `
    label { display: grid; gap: 0.25rem; }
    input[type='text'] { font: inherit; padding: 0.5rem; max-width: 28rem; }
    .source { margin-block: 1rem; max-width: 28rem; }
    .camera { border: 2px dashed var(--line); border-radius: 8px; padding: 0.75rem; }
    .camera.dragging { border-color: var(--accent); }
    video { width: 100%; max-height: 60dvh; background: #000; border-radius: 6px; display: block; }
    .row { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.75rem; }
    button, .button { font: inherit; padding: 0.6rem 1rem; border-radius: 6px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
    .primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .tray { list-style: none; padding: 0; display: flex; gap: 0.5rem; flex-wrap: wrap; }
    .tray li { position: relative; }
    .tray img { width: 7rem; height: 7rem; object-fit: cover; border-radius: 6px; border: 1px solid var(--line); display: block; }
    .remove { position: absolute; top: 0.2rem; right: 0.2rem; padding: 0 0.45rem; background: rgba(0, 0, 0, 0.6); color: #fff; border: 0; }
    .muted { color: var(--muted); }
    .small { font-size: 0.9rem; }
    .error { color: var(--error, #a1260d); }
    .status { padding: 0.75rem; border: 1px solid var(--line); border-radius: 6px; }
  `,
})
export class CapturePage implements OnDestroy {
  protected readonly scans = inject(ScanService);
  protected readonly reader = inject(ReaderService);
  protected readonly max = MAX_PHOTOS_PER_CARD;
  protected readonly photos = signal<Blob[]>([]);
  protected readonly full = computed(() => this.photos().length >= this.max);
  protected readonly cameraOn = signal(false);
  protected readonly cameraError = signal<string | null>(null);
  protected readonly dragging = signal(false);
  protected readonly reading = computed(() => this.scans.items().filter((i) => i.status === 'reading').length);
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  private stream?: MediaStream;

  async startCamera(): Promise<void> {
    this.cameraError.set(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      this.cameraError.set('This browser cannot open the camera here. Use "Add photos" instead.');
      return;
    }
    try {
      // Back camera on phones, as sharp as the camera allows.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 4096 }, height: { ideal: 3072 } },
      });
      this.cameraOn.set(true);
      // Wait a tick for the <video> to exist.
      setTimeout(() => {
        const v = this.video()?.nativeElement;
        if (v && this.stream) v.srcObject = this.stream;
      });
    } catch (err) {
      const name = (err as DOMException)?.name;
      this.cameraError.set(
        name === 'NotAllowedError'
          ? 'Camera permission was refused. Allow the camera for this site in the browser settings, or use "Add photos".'
          : name === 'NotFoundError'
            ? 'No camera found. Use "Add photos" instead.'
            : `The camera did not open (${name ?? err}).`,
      );
    }
  }

  stopCamera(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    this.cameraOn.set(false);
  }

  async snap(): Promise<void> {
    const v = this.video()?.nativeElement;
    if (!v || !v.videoWidth || this.full()) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
    if (blob) this.photos.update((p) => [...p, blob]);
  }

  addFiles(input: HTMLInputElement): void {
    this.addImages(Array.from(input.files ?? []));
    input.value = '';
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    this.addImages(Array.from(event.dataTransfer?.files ?? []));
  }

  removePhoto(index: number): void {
    this.photos.update((p) => p.filter((_, i) => i !== index));
  }

  readCard(): void {
    const photos = this.photos();
    if (!photos.length) return;
    this.scans.addCard(photos.slice(0, this.max));
    this.photos.set(photos.slice(this.max));
  }

  readEach(): void {
    this.photos().forEach((p) => this.scans.addCard([p]));
    this.photos.set([]);
  }

  ngOnDestroy(): void {
    this.stopCamera();
  }

  private addImages(files: File[]): void {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length < files.length) this.cameraError.set('Only photos can be added. Other files were skipped.');
    // More than the per-card limit is fine here: it usually means a pile of cards, read with "Each photo is its own card".
    this.photos.update((p) => [...p, ...images]);
  }
}
