import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { daysUntilBirthday, handbookName, hasNeighborText, neighborBondUnlock, neighborText } from '@/utils/handbook';
import { cuisineByName } from '@/utils/handbookCooking';
import { neighborById, type neighbors } from '@/utils/handbookNeighbors';
import { HandbookHero, HandbookLink, HandbookSection, handbookControl } from '@/components/handbook/HandbookUI';
import { isletById } from '@/utils/handbookStarsea';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { HandbookItemIcon } from '@/components/handbook/HandbookItemIcon';
import { RecipePeekCard } from '@/components/handbook/RecipePeekCard';
import { GiftItemPeek } from '@/components/handbook/GiftItemPeek';
import { GiftTagPeek } from '@/components/handbook/GiftTagPeek';
import { LivingPeekCard } from '@/components/living/LivingPeekCard';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import type { SearchMarket } from '@/components/aggregator/ShopSearchButton';
import { giftTagCount, giftTagItems, giftTagSamples } from '@/utils/handbookGiftTags';
import { giftItem } from '@/utils/handbookGiftItems';
import { useLivingEntries } from '@/utils/livingLookup';
import { giftTarget } from './gifts';

interface DetailProps {
  open: boolean;
  isPage: boolean;
  neighbor: (typeof neighbors)[number];
  owned: ReadonlySet<string>;
  language: string;
  onSelect: (id: string | null) => void;
  onToggle: (id: string) => void;
  onJumpToRecipe?: (recipeId: string) => void;
  onJumpToStarsea?: (isletId: string) => void;
  onSearchAggregator?: SearchMarket;
}

export function NeighborDetail({
  open, isPage, neighbor, owned, language, onSelect, onToggle, onJumpToRecipe, onJumpToStarsea, onSearchAggregator,
}: DetailProps) {
  const { t } = useTranslation();
  const [peekRecipeId, setPeekRecipeId] = useState<string | null>(null);
  const [peekTag, setPeekTag] = useState<{ name: string } | null>(null);
  const [peekLiving, setPeekLiving] = useState<{ name: string; gift: boolean } | null>(null);
  const [peekItem, setPeekItem] = useState<string | null>(null);
  const living = useLivingEntries(open);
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
        <button
          type="button"
          onClick={() => onToggle(neighbor.id)}
          aria-pressed={owned.has(neighbor.id)}
          className={handbookControl}
        >
          {t(owned.has(neighbor.id) ? 'handbook.met' : 'handbook.markMet')}
        </button>
      </HandbookHero>

      <HandbookSection title={t('handbook.gifts')}>
        <p className="text-xs text-text-secondary" data-gifts-hint>{t('handbook.giftsOpen')}</p>
        <div className="grid gap-3 md:grid-cols-3">
          {(['love', 'like', 'dislike'] as const).map((kind) => (
            <div
              key={kind}
              className="grid min-w-0 grid-cols-1 content-start justify-items-start gap-2 rounded-md border border-border bg-bg-canvas p-3"
            >
              <h4 className="text-sm font-semibold">{t(`handbook.${kind}`)}</h4>
              {neighbor.gifts[kind]?.map((gift) =>
                gift.kind === 'tag' ? (
                  (() => {
                    // 有清单的标签整张卡可点，弹出全部物品；没有的（家具和服饰的资料还没加载完）只写名字
                    const list = giftTagItems(gift.name, living, neighbor.id);
                    const count = list && giftTagCount(list);
                    const content = (
                      <>
                        <span className="block">
                          <strong>{nt(gift.name.replace(/^#/, ''))}</strong>
                          {count ? ` · ${t(list?.source === 'recipe' ? 'handbook.giftTagRecipe' : 'handbook.itemCount', { count })}` : ''}
                          {list && <span className="text-text-secondary"> ›</span>}
                        </span>
                        {/* 只露出一行：这一栏放得下几个就显示几个，放不下的换到下一行，被裁掉 */}
                        <span className="mt-1 flex h-6 flex-wrap gap-1 overflow-hidden" data-gift-tag-samples>
                          {giftTagSamples(gift.preview, list).map((itemName) => (
                            <span key={itemName} data-mp-tooltip={itemLabel(itemName)}>
                              <HandbookItemIcon name={itemName} size={24} />
                            </span>
                          ))}
                        </span>
                      </>
                    );
                    const card = 'block w-full rounded-sm border border-border bg-bg-elevated p-2 text-left text-xs';
                    return list ? (
                      <button
                        key={gift.name}
                        type="button"
                        data-gift-tag={gift.name}
                        data-mp-tooltip={t('handbook.giftTagShowAll')}
                        onClick={() => setPeekTag(gift)}
                        className={`${card} transition-colors hover:border-accent/60`}
                      >
                        {content}
                      </button>
                    ) : (
                      <div key={gift.name} className={card}>
                        {content}
                      </div>
                    );
                  })()
                ) : (
                  <HandbookLink key={gift.name} icon={gift.name} onClick={openGift(gift.name)}>
                    {itemLabel(gift.name)}
                    {openGift(gift.name) ? ' ›' : ''}
                  </HandbookLink>
                ),
              )}
            </div>
          ))}
        </div>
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
