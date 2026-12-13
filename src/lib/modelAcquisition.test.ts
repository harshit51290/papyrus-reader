/**
 * Tests for model recommendations and download planning (features 663 and
 * 665). No network and no model download is involved: the tests check which
 * installed loaders fit a machine and that a resume never asks for more bytes
 * than the file contains.
 */

import { describe, expect, it } from 'vitest';
import {
  downloadComplete,
  downloadLabel,
  downloadProgress,
  MODEL_CATALOG,
  newDownload,
  recommendationLabel,
  recommendedModels,
  resumeOffset,
} from '@/lib/modelAcquisition';

const specs = (ramGb: number, gpuVramGb: number, hasGpu = true) => ({
  ramGb,
  gpuVramGb,
  hasGpu,
});

describe('recommended models (feature 663)', () => {
  it('recommends only loaders this repository has', () => {
    expect(MODEL_CATALOG.map((model) => model.id)).toEqual(['paradee-8m', 'kokoro-82m']);
    expect(recommendedModels(specs(2, 0, false)).map((model) => model.id)).toEqual(['paradee-8m']);
  });

  it('adds Kokoro once the machine can hold it', () => {
    const ids = recommendedModels(specs(8, 0, false)).map((model) => model.id);
    expect(ids).toEqual(['paradee-8m', 'kokoro-82m']);
    expect(recommendationLabel(specs(8, 0, false))).toContain('2 model');
  });

  it('orders by size so the light model is first', () => {
    const models = recommendedModels(specs(16, 8));
    expect(models[0].parametersMillions).toBeLessThan(models[1].parametersMillions);
  });
});

describe('resumable download planning (feature 665)', () => {
  it('starts at zero and resumes from what was kept', () => {
    const plan = newDownload('paradee', 1000);
    expect(plan).toEqual({ id: 'paradee', totalBytes: 1000, downloadedBytes: 0 });
    expect(resumeOffset(plan!)).toBe(0);
    expect(resumeOffset(downloadProgress(plan!, 250))).toBe(250);
  });

  it('never overshoots the declared size', () => {
    const plan = downloadProgress(newDownload('paradee', 1000)!, 5000);
    expect(plan.downloadedBytes).toBe(1000);
    expect(downloadComplete(plan)).toBe(true);
    expect(downloadLabel(plan)).toBe('100%');
  });

  it('refuses a corrupt size and ignores corrupt progress', () => {
    expect(newDownload('x', 0)).toBeNull();
    expect(newDownload('x', Number.NaN)).toBeNull();
    const plan = newDownload('x', 100)!;
    expect(downloadProgress(plan, -5).downloadedBytes).toBe(0);
    expect(downloadProgress(plan, Number.NaN).downloadedBytes).toBe(0);
    expect(downloadLabel(plan)).toBe('0%');
  });
});
