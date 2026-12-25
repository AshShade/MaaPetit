import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { daysUntilBirthday, handbookName, hasNeighborText, neighborBondUnlock, neighborText } from '@/utils/handbook';
import { cuisineByName } from '@/utils/handbookCooking';
import { neighborById, type Gift, type neighbors } from '@/utils/handbookNeighbors';
import { HandbookHero, HandbookLink, HandbookSection, handbookControl } from '@/components/handbook/HandbookUI';
import { isletById } from '@/utils/handbookStarsea';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { HandbookItemIcon } from '@/components/handbook/HandbookItemIcon';
import { RecipePeekCard } from '@/components/handbook/RecipePeekCard';
import { GiftItemPeek } from '@/components/handbook/GiftItemPeek';
import { GiftTagPeek } from '@/components/handbook/GiftTagPeek';
import { NeighborGifts } from '@/components/handbook/NeighborGifts';
import { LivingPeekCard } from '@/components/living/LivingPeekCard';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import type { SearchMarket } from '@/components/aggregator/ShopSearchButton';
import { giftItem } from '@/utils/handbookGiftItems';
import { useLivingEntries } from '@/utils/livingLookup';
import type { GiftReaction } from '@/utils/neighborGifts';
import { foundCount, foundState, giftKey, NEXT_FOUND } from '@/utils/neighborRecord';
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import { giftTarget } from './gifts';
import { NeighborRecordError } from './NeighborRecordError';

interface DetailProps {
  open: boolean;
  isPage: boolean;
  neighbor: (typeof neighbors)[number];
  owned: ReadonlySet<string>;
  /** 记录里解锁过喜好的：肯定已经结识，不能取消 */
  certain: ReadonlySet<string>;
  language: string;
  onSelect: (id: string | null) => void;
  onToggle: (id: string) => void;
  onJumpToRecipe?: (recipeId: string) => void;
  onJumpToStarsea?: (isletId: string) => void;
  onSearchAggregator?: SearchMarket;
}

export function NeighborDetail({
  open, isPage, neighbor, owned, certain, language, onSelect, onToggle, onJumpToRecipe, onJumpToStarsea, onSearchAggregator,
}: DetailProps) {
  const { t } = useTranslation();
  const [peekRecipeId, setPeekRecipeId] = useState<string | null>(null);
  const [peekTag, setPeekTag] = useState<(Gift & { reaction: GiftReaction }) | null>(null);
  const [peekLiving, setPeekLiving] = useState<{ name: string; gift: boolean } | null>(null);
  const [peekItem, setPeekItem] = useState<string | null>(null);
  const living = useLivingEntries(open);
  const { accountKey, found, change: changeRecord } = useNeighborRecord();
  const counted = foundCount(neighbor, found[neighbor.id]);
  /** 手动改一条喜好解锁了没有 */
  const toggleFound = (reaction: GiftReaction, gift: Gift) => {
    const next = NEXT_FOUND[foundState(found[neighbor.id], reaction, gift)];
    void changeRecord({ found: { [neighbor.id]: { [reaction]: { [giftKey(gift)]: next } } } });
  };
  const outfit = neighbor.bestieOutfit?.names['zh-CN'];
  const name = handbookName(neighbor.names, language);
  const nt = (text: string) => neighborText(text, language);
  /** 物品的名字：友邻资料的译名只覆盖一部分，没有的用聚合站的物品译名 */
  const itemLabel = (text: string) => {
    const own = nt(text);
    return own !== text ? own : marketItemName(text, language);
  };
  /** 点开一样礼物，不销毁友邻手册；没有资料的返回 undefined，不做假链接 */
  const openGift = (gift: string): (() => void) | undefined => {
    const target = giftTarget(gift, living);
    switch (target?.type) {
      case 'recipe': return () => setPeekRecipeId(target.id);
      case 'living': return () => setPeekLiving({ name: target.name, gift: true });
      case 'item': return () => setPeekItem(target.name);
      default: return undefined;
    }
  };
  /** 去聚合站或料理页面前，把弹出来的都关掉 */
  const leave = (go: () => void) => {
    setPeekRecipeId(null);
    setPeekTag(null);
    setPeekLiving(null);
    setPeekItem(null);
    go();
  };
  const searchMarket: SearchMarket | undefined = onSearchAggregator && ((query, channel) => leave(() => onSearchAggregator(query, channel)));
  const isZh = language.toLowerCase().startsWith('zh');
  // Player nicknames have no official non-Chinese source; show only translated ones for non-zh locales.
  const playerNicknames = (isZh ? neighbor.playerNicknames : neighbor.playerNicknames.filter((nick) => hasNeighborText(nick, language))).map(nt);
  const recipe = cuisineByName.get(neighbor.recipe.names['zh-CN']);
  const friend = neighbor.friendId ? neighborById.get(neighbor.friendId) : undefined;
  const birthday = daysUntilBirthday(neighbor.birthday.month, neighbor.birthday.day);

  const detailContent = (
    <div className="space-y-4">
      <HandbookHero
        name={name}
        icon={neighbor.names['zh-CN']}
        caption={nt(neighbor.nickname)}
      >
        <p className="text-sm">
          {neighbor.hobbies
            .map((hobby) => (hobby.endsWith('高手') ? `☆ ${nt(hobby)}` : nt(hobby)))
            .join(' · ')}
        </p>
        {playerNicknames.length > 0 && <p className="text-sm text-text-secondary">{playerNicknames.join(' · ')}</p>}
        {certain.has(neighbor.id) ? <p className="text-sm text-text-secondary">{t('handbook.met')}</p> : (
          <button
            type="button"
            onClick={() => onToggle(neighbor.id)}
            aria-pressed={owned.has(neighbor.id)}
            className={handbookControl}
          >
            {t(owned.has(neighbor.id) ? 'handbook.met' : 'handbook.markMet')}
          </button>
        )}
      </HandbookHero>

      <HandbookSection
        title={t('handbook.gifts')}
        actions={counted && <span className="text-xs tabular-nums text-text-secondary" data-gifts-found>{t('handbook.giftsFound', counted)}</span>}
      >
        <p className="text-xs text-text-secondary" data-gifts-hint>
          {t('handbook.giftsOpen')}
        </p>
        <NeighborRecordError />
        <NeighborGifts
          neighbor={neighbor}
          living={living}
          found={found[neighbor.id]}
          tagLabel={nt}
          itemLabel={itemLabel}
          opener={openGift}
          onOpenTag={(reaction, tag) => setPeekTag({ ...tag, reaction })}
          onToggle={accountKey === null ? undefined : toggleFound}
        />
      </HandbookSection>

      <HandbookSection title={t('handbook.signatureRecipe')}>
        <HandbookLink
          icon={neighbor.recipe.names['zh-CN']}
          onClick={recipe ? () => setPeekRecipeId(recipe.id) : undefined}
        >
          {handbookName(neighbor.recipe.names, language)}
          {recipe ? ' ›' : ''}
        </HandbookLink>
      </HandbookSection>

      <HandbookSection title={t('handbook.birthdaySchedule')}>
        <div className="flex flex-wrap gap-3 text-sm">
          <span>
            {t('handbook.birthday', neighbor.birthday)} ·{' '}
            {birthday ? t('handbook.daysUntil', { count: birthday }) : t('handbook.today')}
          </span>
          {neighbor.schedule ? (
            <>
              <span>{t('handbook.out', { time: neighbor.schedule.out })}</span>
              <span>{t('handbook.home', { time: neighbor.schedule.home })}</span>
            </>
          ) : (
            <span className="text-text-secondary">{t('handbook.scheduleUnknown')}</span>
          )}
        </div>
        {neighbor.bestieOutfit && (
          <HandbookLink
            icon={neighbor.bestieOutfit.names['zh-CN']}
            onClick={outfit && living.has(outfit) ? () => setPeekLiving({ name: outfit, gift: false }) : undefined}
          >
            {handbookName(neighbor.bestieOutfit.names, language)}
            {outfit && living.has(outfit) ? ' ›' : ''}
          </HandbookLink>
        )}
      </HandbookSection>

      <HandbookSection title={t('handbook.abilities')}>
        <ul className="grid gap-2 sm:grid-cols-2">
          {neighbor.abilities.map((ability) => (
            <li
              key={ability.name}
              className={`rounded-md border p-2.5 text-sm ${ability.common ? 'border-border bg-bg-canvas' : 'border-accent/40 bg-[var(--mp-accent-soft)]'}`}
            >
              <strong>
                Lv.{ability.level} · {nt(ability.name)}
              </strong>
              <p className="mt-0.5 text-xs text-text-secondary">{nt(ability.desc)}</p>
            </li>
          ))}
        </ul>
      </HandbookSection>

      <HandbookSection title={t('handbook.bond')}>
        <ul className="divide-y divide-border rounded-md border border-border bg-bg-canvas">
          {neighbor.bond.map(({ level, unlock }) => {
            const reward = neighbor.rewards.find((r) => r.level === level);
            return (
              <li
                key={level}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex w-11 shrink-0 font-semibold tabular-nums text-accent">
                    Lv.{level}
                  </span>
                  <span className="text-text-primary">{neighborBondUnlock(unlock, t, language)}</span>
                </div>
                {reward && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary shrink-0">
                    <HandbookItemIcon name={reward.name} size={22} />
                    <span>{nt(reward.name)}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {friend && (
          <HandbookLink icon={friend.names['zh-CN']} onClick={() => onSelect(friend.id)}>
            {t('handbook.friend')} · {handbookName(friend.names, language)} ›
          </HandbookLink>
        )}
      </HandbookSection>

      <HandbookSection title={t('handbook.encounters')}>
        <div className="flex flex-wrap gap-2">
          {neighbor.encounterIsletIds.length ? (
            neighbor.encounterIsletIds.map((isletId) => {
              const islet = isletById.get(isletId);
              return (
                islet && (
                  <HandbookLink
                    key={isletId}
                    onClick={onJumpToStarsea && (() => onJumpToStarsea(isletId))}
                  >
                    {handbookName(islet.names, language)} ›
                  </HandbookLink>
                )
              );
            })
          ) : (
            <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>
          )}
        </div>
      </HandbookSection>
    </div>
  );

  return (
    <>
      {isPage ? (
        <DialogFrame open onClose={() => onSelect(null)} title={name} width={760} closeLabel={t('common.close')}>
          {detailContent}
        </DialogFrame>
      ) : detailContent}
      <RecipePeekCard
        recipeId={peekRecipeId}
        onClose={() => setPeekRecipeId(null)}
        onOpenWorkbench={onJumpToRecipe && ((recipeId) => leave(() => onJumpToRecipe(recipeId)))}
      />
      <GiftTagPeek
        tag={peekTag}
        neighborId={neighbor.id}
        label={itemLabel}
        onClose={() => setPeekTag(null)}
        living={living}
        opener={openGift}
        market={Boolean(onSearchAggregator)}
        found={peekTag ? foundState(found[neighbor.id], peekTag.reaction, peekTag) : 'unknown'}
        onToggleFound={accountKey === null ? undefined : () => peekTag && toggleFound(peekTag.reaction, peekTag)}
      />
      <LivingPeekCard
        entry={(peekLiving && living.get(peekLiving.name)) || null}
        gift={peekLiving?.gift}
        onClose={() => setPeekLiving(null)}
        onSearchAggregator={searchMarket}
      />
      <GiftItemPeek
        item={peekItem === null ? null : giftItem(peekItem)}
        label={itemLabel}
        onClose={() => setPeekItem(null)}
        onSearchAggregator={searchMarket}
      />
    </>
  );
}
