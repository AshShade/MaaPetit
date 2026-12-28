export const CROP_META_KEY = 'maapetit-crop-meta-v1';

interface StoredCropMeta {
  plantingLevel: number;
  pityCount: number;
}

export function loadCropMeta(): StoredCropMeta {
  try {
    const raw = localStorage.getItem(CROP_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredCropMeta>;
      return {
        plantingLevel: Math.max(1, Math.min(12, typeof parsed?.plantingLevel === 'number' ? Math.trunc(parsed.plantingLevel) : 6)),
        pityCount: Math.max(0, Math.min(4, typeof parsed?.pityCount === 'number' ? Math.trunc(parsed.pityCount) : 0)),
      };
    }
  } catch {
    // 忽略损坏缓存
  }
  return { plantingLevel: 6, pityCount: 0 };
}
