import { Component, ElementRef, OnDestroy, input, output, viewChild } from '@angular/core';
import Cropper from 'cropperjs';
import { Crop, tidyCrop } from './crop';

/** A drag-to-adjust crop box over one photo (Cropper.js). */
@Component({
  selector: 'app-crop-editor',
  template: `
    <div class="frame">
      <img #img [src]="src()" alt="Photo to crop" (load)="start()" />
    </div>
    <div class="row">
      <button type="button" class="primary" (click)="apply()">Use this crop</button>
      <button type="button" (click)="done.emit(null)">Keep whole photo</button>
      <button type="button" (click)="cancel.emit()">Cancel</button>
    </div>
  `,
  styles: `
    .frame { max-height: 70dvh; background: #000; border-radius: 6px; overflow: hidden; }
    img { display: block; max-width: 100%; }
    .row { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
    button { font: inherit; padding: 0.5rem 0.9rem; border-radius: 6px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
    .primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  `,
})
export class CropEditor implements OnDestroy {
  readonly src = input.required<string>();
  readonly crop = input<Crop | null | undefined>(null);
  /** The new crop, or null for the whole photo. */
  readonly done = output<Crop | null>();
  readonly cancel = output<void>();
  private readonly img = viewChild.required<ElementRef<HTMLImageElement>>('img');
  private cropper?: Cropper;

  start(): void {
    this.cropper?.destroy();
    const initial = this.crop();
    this.cropper = new Cropper(this.img().nativeElement, {
      viewMode: 1, // keep the box inside the photo
      autoCropArea: 1,
      zoomable: false,
      rotatable: false,
      scalable: false,
      // The browser already turns the photo upright; the saved crop uses the same upright photo.
      checkOrientation: false,
      minContainerHeight: 200,
      ready: () => {
        if (!initial || !this.cropper) return;
        const { naturalWidth: w, naturalHeight: h } = this.cropper.getImageData();
        this.cropper.setData({ x: initial.x * w, y: initial.y * h, width: initial.width * w, height: initial.height * h, rotate: 0, scaleX: 1, scaleY: 1 });
      },
    });
  }

  apply(): void {
    if (!this.cropper) return;
    const d = this.cropper.getData();
    const { naturalWidth: w, naturalHeight: h } = this.cropper.getImageData();
    this.done.emit(tidyCrop({ x: d.x / w, y: d.y / h, width: d.width / w, height: d.height / h }));
  }

  ngOnDestroy(): void {
    this.cropper?.destroy();
  }
}
