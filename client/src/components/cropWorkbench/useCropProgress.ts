import { useState } from 'react';
import { useSaveWorkbenchProgress } from '@/hooks/useSaveWorkbenchProgress';
import { ticked, useEditableMarks } from '@/records/marks/store';
import { cropHandbook } from '@/catalog/handbookCrops';
import { CROP_CATALOG } from '@/catalog/cropPlanting';
import { CROP_META_KEY, loadCropMeta } from './cropProgress';

export function useCropProgress(open: boolean) {
  const [codexPanel, setCodexPanel] = useState<'forms' | 'levels' | null>(null);
  const { marked: ownedFruits, setMarked: setOwnedFruits, notice, otherAccount } = useEditableMarks(cropHandbook, open);
  const [meta, setMeta] = useState(loadCropMeta);
  const metaSaveFailed = useSaveWorkbenchProgress(CROP_META_KEY, meta, open, JSON.stringify, {
    load: loadCropMeta,
    apply: setMeta,
  });
  const toggleOwnedFruit = (fruitId: number) => {
    setOwnedFruits((prev) => ticked(prev, [fruitId], !prev.has(fruitId)));
  };

  const toggleWholeCropOwned = (seedId: number, markAll: boolean) => {
    const crop = CROP_CATALOG.find(c => c.seedId === seedId);
    if (!crop) return;
    setOwnedFruits((prev) => ticked(prev, crop.fruits.map(({ id }) => id), markAll));
  };

  return {
    codexPanel,
    togglePanel: (id: 'forms' | 'levels') => setCodexPanel(panel => panel === id ? null : id),
    /** 收集了哪些果实；null 是还不知道 */
    ownedFruits,
    totalFruitsCount: cropHandbook.ids.size,
    plantingLevel: meta.plantingLevel,
    pityCount: meta.pityCount,
    notice,
    metaSaveFailed,
    otherAccount,
    toggleOwnedFruit,
    toggleWholeCropOwned,
    clearOwned: ownedFruits?.size ? () => setOwnedFruits(new Set()) : undefined,
    setLevel: (plantingLevel: number) => setMeta(prev => ({ ...prev, plantingLevel })),
    setPity: (pityCount: number) => setMeta(prev => ({ ...prev, pityCount })),
  };
}
