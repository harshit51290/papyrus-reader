/**
 * Model recommendations and download planning (features 663 and 665).
 *
 * The catalog is a list of models the app already knows how to load — Paradee
 * 8M and Kokoro 82M — so "recommended" means "fits this machine and this
 * backend", not an opinion fetched from a service. The download helper plans
 * resumes and reports progress; the actual HTTP transfer belongs to the
 * installer, and a failed checksum is checked before adoption.
 */

import {
  MODEL_TIER_PARAMS,
  recommendModelTier,
  type MachineSpecs,
  type ModelTier,
} from '@/lib/systemPolicies';

/** A model the reader can actually install. */
export interface ModelListing {
  readonly id: string;
  readonly name: string;
  readonly tier: ModelTier;
  readonly parametersMillions: number;
  readonly languages: readonly string[];
}

/** Only models whose loader exists in this repository. */
export const MODEL_CATALOG: readonly ModelListing[] = [
  {
    id: 'paradee-8m',
    name: 'Paradee 8M v1.2',
    tier: 'tiny',
    parametersMillions: 8,
    languages: ['en'],
  },
  {
    id: 'kokoro-82m',
    name: 'Kokoro 82M',
    tier: 'small',
    parametersMillions: 82,
    languages: ['en'],
  },
];

/** Feature 663: models that fit the machine, smallest first. */
export function recommendedModels(specs: MachineSpecs): ModelListing[] {
  const tier = recommendModelTier(specs);
  const tiers: ModelTier[] = ['tiny', 'small', 'medium', 'large'];
  const limit = tiers.indexOf(tier);
  return MODEL_CATALOG.filter((model) => tiers.indexOf(model.tier) <= limit).sort(
    (a, b) => a.parametersMillions - b.parametersMillions,
  );
}

export function recommendationLabel(specs: MachineSpecs): string {
  const models = recommendedModels(specs);
  const params = MODEL_TIER_PARAMS[recommendModelTier(specs)];
  return `${models.length} model(s) fit, up to ~${params}M parameters`;
}

// ---- 665. One-click download with resume ---------------------------------

/** The state of a resumable download, in bytes. */
export interface DownloadPlan {
  readonly id: string;
  readonly totalBytes: number;
  readonly downloadedBytes: number;
}

export function newDownload(id: string, totalBytes: number): DownloadPlan | null {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  return { id, totalBytes, downloadedBytes: 0 };
}

/** Where a resumed transfer asks the server to start. */
export function resumeOffset(plan: DownloadPlan): number {
  return Math.min(plan.totalBytes, Math.max(0, Math.floor(plan.downloadedBytes)));
}

/** Apply received bytes without overshooting the declared size. */
export function downloadProgress(plan: DownloadPlan, receivedBytes: number): DownloadPlan {
  const added = Number.isFinite(receivedBytes) ? Math.max(0, receivedBytes) : 0;
  return {
    ...plan,
    downloadedBytes: Math.min(plan.totalBytes, plan.downloadedBytes + added),
  };
}

export function downloadComplete(plan: DownloadPlan): boolean {
  return plan.downloadedBytes >= plan.totalBytes;
}

/** A label that never divides by zero on a zero-length download. */
export function downloadLabel(plan: DownloadPlan): string {
  const percent =
    plan.totalBytes === 0 ? 0 : Math.round((plan.downloadedBytes / plan.totalBytes) * 100);
  return `${percent}%`;
}
