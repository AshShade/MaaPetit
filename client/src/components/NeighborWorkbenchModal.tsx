import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { CollectIconHint } from './handbook/CollectIcon';
import { HandbookBatchMarkButton } from './handbook/HandbookBatchMarkButton';
import { NeighborScanControls } from './handbook/NeighborScanControls';
import { BagControls } from './living/BagControls';
import { neighbors } from '@/utils/handbookNeighbors';
import { NeighborListView, NeighborGridView } from '@/modules/neighbor/NeighborCollection';
import { NeighborDetail } from '@/modules/neighbor/NeighborDetail';
import { NeighborGiftPlan } from '@/modules/neighbor/NeighborGiftPlan';
import { NeighborRecordError } from '@/modules/neighbor/NeighborRecordError';
import { useNeighborBrowser } from '@/modules/neighbor/useNeighborBrowser';
import {
  HandbookChoice, HandbookLayoutToggle, HandbookModal, HandbookProgressPill, HandbookSearch, HandbookTabLabel,
  type HandbookLayout,
} from './handbook/HandbookUI';
import { AccountPicker } from './ui/AccountPicker';
import { PageHeaderTabs } from './ui/PageFrame';
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import { BAG_SECTIONS } from '@/utils/bagLiving';
import type { SearchMarket } from './aggregator/ShopSearchButton';

const TABS = ['browse', 'gifts'] as const;

interface Props {
  open: boolean;
  onClose: () => void;
  navigationBack?: () => void;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  initialNeighborId?: string | null;
  jumpSeq?: number;
  onJumpToRecipe?: (recipeId: string) => void;
  onJumpToStarsea?: (isletId: string) => void;
  onSearchAggregator?: SearchMarket;
}

export function NeighborWorkbenchModal({
  open,
  onClose,
  navigationBack,
  variant = 'modal',
  backBanner,
  initialNeighborId,
  jumpSeq,
  onJumpToRecipe,
  onJumpToStarsea,
  onSearchAggregator,
}: Props) {
  const { t, i18n } = useTranslation();
  const language = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const isPage = variant === 'page';
  const [tab, setTab] = useState<(typeof TABS)[number]>('browse');
  const choosing = isPage && tab === 'gifts';
  const [layout, setLayout] = useState<HandbookLayout>('grid');
  const { neighbor, select, query, setQuery, mode, setMode, visible, owned, certain, found, saveFailed, mark, toggleNeighbor } =
    useNeighborBrowser(open, isPage, language, initialNeighborId, jumpSeq);
  const { accountKey, accounts, chosenKey, selectAccount } = useNeighborRecord();
  // 选的账号读不出来时也写着它，这样才换得回别的
  const accountPicker = accounts.length > 1 && (
    <AccountPicker accounts={accounts} selected={accountKey ?? chosenKey ?? ''} onSelect={(key) => void selectAccount(key)} />
  );
  const Collection = layout === 'list' ? NeighborListView : NeighborGridView;

  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      variant={variant}
      backBanner={backBanner}
      navigationBack={navigationBack}
      onBack={!isPage && neighbor ? () => select(null) : undefined}
      title={isPage ? t('handbook.neighbors', '友邻手册') : t('handbook.neighborsTitle')}
      saveFailed={saveFailed}
      tabKey={tab}
      navigation={isPage ? (
        <PageHeaderTabs
          overflowLabel={t('common.more')}
          ariaLabel={t('handbook.neighbors', '友邻手册')}
          activeId={tab}
          items={TABS.map((name) => ({ id: name, content: <HandbookTabLabel label={t(`giftPlan.tabs.${name}`)} /> }))}
          layoutKey={TABS.map((name) => t(`giftPlan.tabs.${name}`)).join('|')}
          onSelect={setTab}
        />
      ) : undefined}
      context={
        isPage && (accountPicker || !choosing) ? (
          <>
            {accountPicker}
            {!choosing && (
              <HandbookProgressPill
                label={t('handbook.met')}
                current={owned.size}
                total={neighbors.length}
                tone="ok"
              />
            )}
          </>
        ) : undefined
      }
      actions={isPage ? <>{choosing && <BagControls section={BAG_SECTIONS} />}<NeighborScanControls /></> : undefined}
    >
      {!isPage && accountPicker && <div className="mb-3">{accountPicker}</div>}
      {choosing ? (
        <NeighborGiftPlan
          open={open}
          owned={owned}
          language={language}
          onJumpToRecipe={onJumpToRecipe}
          onSearchAggregator={onSearchAggregator}
        />
      ) : (isPage || !neighbor) && (
        <div className="space-y-3">
          <NeighborRecordError />
          <div className="mp-surface px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
              <HandbookSearch
                value={query}
                onChange={setQuery}
                placeholder={isPage ? t('handbook.neighborSearchPlaceholder') : undefined}
              />
              <HandbookChoice
                value={mode}
                label={t('handbook.progress')}
                onChange={setMode}
                options={[
                  { id: 'all', label: `${t('handbook.all')} ${neighbors.length}` },
                  { id: 'missing', label: `${t('handbook.unmet')} ${neighbors.length - owned.size}` },
                  { id: 'owned', label: `${t('handbook.met')} ${owned.size}` },
                ]}
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <HandbookBatchMarkButton
                ids={visible.map((item) => item.id).filter((known) => !certain.has(known))}
                owned={owned}
                onApply={mark}
              />
              <HandbookLayoutToggle value={layout} onChange={setLayout} />
            </div>
          </div>

          <CollectIconHint>{t('handbook.collectIconHint', { state: t('handbook.met') })}</CollectIconHint>

          {visible.length ? (
            <Collection
              items={visible}
              owned={owned}
              certain={certain}
              language={language}
              found={found}
              onSelect={select}
              onToggle={toggleNeighbor}
            />
          ) : (
            <p className="py-10 text-center text-sm text-text-secondary">{t('handbook.noResults')}</p>
          )}
        </div>
      )}

      {neighbor && (
        <NeighborDetail
          key={neighbor.id}
          open={open}
          isPage={isPage}
          neighbor={neighbor}
          owned={owned}
          certain={certain}
          language={language}
          onSelect={select}
          onToggle={toggleNeighbor}
          onJumpToRecipe={onJumpToRecipe}
          onJumpToStarsea={onJumpToStarsea}
          onSearchAggregator={onSearchAggregator}
        />
      )}
    </HandbookModal>
  );
}
