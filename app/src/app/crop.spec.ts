import { cropsFromReader, tidyCrop } from './crop';

describe('cropsFromReader', () => {
  it('turns Gemini boxes into crops with a margin, one per photo', () => {
    const crops = cropsFromReader([{ photo: 2, box: [100, 200, 600, 900] }], 2);
    expect(crops[0]).toBeNull();
    expect(crops[1]!.x).toBeCloseTo(0.185);
    expect(crops[1]!.y).toBeCloseTo(0.085);
    expect(crops[1]!.width).toBeCloseTo(0.73);
    expect(crops[1]!.height).toBeCloseTo(0.53);
  });

  it('accepts photo numbers from 0, missing numbers and 0-1 boxes', () => {
    expect(cropsFromReader([{ photo: 0, box: [100, 200, 600, 900] }], 1)[0]).not.toBeNull();
    expect(cropsFromReader([{ box: [100, 200, 600, 900] }], 1)[0]).not.toBeNull();
    expect(cropsFromReader([{ photo: 1, box: [0.1, 0.2, 0.6, 0.9] }], 1)[0]!.x).toBeCloseTo(0.185);
  });

  it('ignores junk, bad indexes, tiny boxes and nearly whole photos', () => {
    expect(cropsFromReader('x', 1)).toEqual([null]);
    expect(cropsFromReader([{ photo: 3, box: [0, 0, 500, 500] }], 1)).toEqual([null]);
    expect(cropsFromReader([{ photo: 1, box: [500, 500, 400, 600] }], 1)).toEqual([null]);
    expect(cropsFromReader([{ photo: 1, box: [400, 400, 450, 450] }], 1)).toEqual([null]);
    expect(cropsFromReader([{ photo: 1, box: [5, 5, 995, 995] }], 1)).toEqual([null]);
  });
});

describe('tidyCrop', () => {
  it('keeps crops inside the photo', () => {
    expect(tidyCrop({ x: -0.1, y: 0.5, width: 0.6, height: 0.8 })).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 });
  });
});
