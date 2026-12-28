import { useEffect, useMemo, useRef, useState } from 'react';
import { matchesProgress } from '@/records/marks';
import { useHandbookMarks } from '@/records/marks/store';
import { handbookName } from '@/catalog/gameNames';
import { filterNeighbors, neighborById, neighborHandbook } from '@/catalog/handbookNeighbors';
import { metByRecord } from '@/records/neighbors';
import { useNeighborRecord } from '@/records/neighbors/store';
import type { ProgressFilter } from '@/components/ui/HandbookUI';

export function useNeighborBrowser(
  open: boolean, isPage: boolean, language: string, initialNeighborId?: string | null, jumpSeq?: number,
) {
  const [id, setId] = useState(initialNeighborId);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<ProgressFilter>('all');
  const { owned: marked, saveFailed, toggle, mark } = useHandbookMarks(
    'maapetit-neighbor-met-v1',
    neighborHandbook.ids,
    open,
    (neighborId) => {
      const neighbor = neighborById.get(neighborId);
      return neighbor ? handbookName(neighbor.names, language) : undefined;
    },
  );

  const { found, settled, load: loadRecord } = useNeighborRecord();
  useEffect(() => {
    if (open) void loadRecord();
  }, [open, loadRecord]);
  // 解锁过喜好的、入住了的肯定已经结识。手动标的几个账号共用，这个账号的记录不写进去，只在显示时合起来
  const certain = useMemo(() => new Set(metByRecord(found, settled).filter((known) => neighborHandbook.ids.has(known))), [found, settled]);
  const owned = useMemo(() => new Set([...marked, ...certain]), [marked, certain]);

  const lastAppliedJumpSeqRef = useRef<number>(0);
  const initializedModalRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (isPage && jumpSeq !== undefined) {
      if (jumpSeq === 0 || jumpSeq === lastAppliedJumpSeqRef.current) return;
      lastAppliedJumpSeqRef.current = jumpSeq;
    } else if (!isPage) {
      if (initializedModalRef.current) return;
      initializedModalRef.current = true;
    }
    if (initialNeighborId !== undefined) {
      setId(initialNeighborId);
    }
  }, [open, isPage, jumpSeq, initialNeighborId]);

  const neighbor = id ? neighborById.get(id) : undefined;
  const visible = filterNeighbors(query).filter(({ id: known }) => matchesProgress(mode, owned.has(known)));
  function toggleNeighbor(neighborId: string) {
    const item = neighborById.get(neighborId);
    if (item) toggle(neighborId, handbookName(item.names, language));
  }
  return { neighbor, select: setId, query, setQuery, mode, setMode, visible, owned, certain, found, saveFailed, mark, toggleNeighbor };
}
