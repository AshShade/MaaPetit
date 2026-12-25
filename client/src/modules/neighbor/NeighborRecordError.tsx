import { useTranslation } from 'react-i18next';
import { useNeighborRecord } from '@/stores/neighborRecordStore';

/** 记录读不出来不能像是没记过，列表和详情里都写 */
export function NeighborRecordError() {
  const { t } = useTranslation();
  const error = useNeighborRecord((state) => state.error);
  if (error === null) return null;
  return (
    <p role="alert" className="text-xs text-error [overflow-wrap:anywhere]">{t('handbook.neighborLoadFailed', { error })}</p>
  );
}
