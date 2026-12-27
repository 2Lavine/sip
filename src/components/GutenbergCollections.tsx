/**
 * [INPUT]: gutenbergShelf 提供按书号编排的书单。ShelfJacket 使用本机版画。
 * [OUTPUT]: GutenbergCollections 展示推荐书单和完整目录。选中后交给父级筛选书格。
 * [POS]: GutenbergShelf 内的书单入口。目录独立滚动，不改变书城位置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Scroll, signal, Text, View } from "nsh";
import { t } from "../utils/i18n";
import { collections, pickById, type Collection } from "../utils/gutenbergShelf";
import { ChevronRight, Ico } from "./Icons";
import { ShelfJacket } from "./ShelfJacket";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function GutenbergCollections(p: { width: () => number; select: (list: Collection) => void }) {
  const browsing = signal(false);
  const count = () => p.width() >= 920 ? 3 : p.width() >= 590 ? 2 : 1;
  const open = (list: Collection) => {
    browsing.set(false);
    p.select(list);
  };
  return (
    <View class="gap-2">
      <View class="flex-row items-center justify-between">
        <Text class="text-[15px] text-foreground font-semibold">{t("gutenbergShelf.collections")}</Text>
        <SipButton testID="pick-lists" size="sm" variant="ghost"
          label={t("gutenbergShelf.allLists", { n: collections.length })}
          onPress={() => browsing.set(true)} />
      </View>
      <View class="flex-row gap-3">
        <Each of={collections.slice(0, count())}>
          {(entry) => (
            <View testID={"pick-list-" + entry().ids[0]} role="button" accessibilityLabel={entry().name}
              class="flex-1 min-w-0 flex-row items-center rounded-xl bg-secondary/60 hover:bg-accent px-3.5 py-3 gap-3"
              style={{ cursor: "pointer" }} onPress={() => open(entry())}>
              <View style={{ width: 68, height: 78, flexShrink: 0 }}>
                {[1, 0].map(i => {
                  const book = pickById(entry().ids[i])!;
                  return (
                    <View class="absolute rounded overflow-hidden shadow-sm" style={{ left: i * 20, top: i ? 0 : 10, width: 48, height: 68 }}>
                      <ShelfJacket id={"pg-" + book.id} width={48} title={book.alias || book.title} author="" />
                    </View>
                  );
                })}
              </View>
              <View class="flex-1 min-w-0 gap-1">
                <View class="flex-row items-center gap-1">
                  <Text class="text-[14px] font-semibold text-foreground line-clamp-1">{entry().name}</Text>
                  <Ico icon={ChevronRight} size={13} class="text-muted-foreground" />
                </View>
                <Text class="text-[12px] leading-[18px] text-muted-foreground line-clamp-3">{entry().note}</Text>
              </View>
            </View>
          )}
        </Each>
      </View>
      <If when={browsing()}>
        <SipDialog title={t("gutenbergShelf.collections")} testID="pick-directory"
          size="md" height={560} closeLabel={t("gutenbergShelf.close")} onClose={() => browsing.set(false)}>
          <Scroll class="flex-1 min-h-0" contentStyle={{ gap: 4 }}>
            {collections.map(list => (
              <View testID={"pick-directory-" + list.ids[0]} role="button" accessibilityLabel={list.name}
                class="p-3 rounded-lg hover:bg-accent gap-1" style={{ cursor: "pointer" }} onPress={() => open(list)}>
                <View class="flex-row items-center gap-2">
                  <Text class="text-foreground text-[15px] font-semibold">{list.name}</Text>
                  <Text class="text-[12px] text-muted-foreground">{t("gutenbergShelf.total", { n: list.ids.length })}</Text>
                  <Ico icon={ChevronRight} size={13} class="text-muted-foreground" />
                </View>
                <Text class="text-[13px] leading-[20px] text-muted-foreground">{list.note}</Text>
              </View>
            ))}
          </Scroll>
        </SipDialog>
      </If>
    </View>
  );
}
