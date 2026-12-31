/**
 * [INPUT]: depends on nsh primitives (Image, signal, Text, View), Input from "nsh/base", SipDialog, SipButton, Icons, i18n, types (Luminary*), store/luminaries
 * [OUTPUT]: exports LuminaryAvatar (with stable monogram fallback), CreateLuminaryDialog, AddLuminaryItemDialog, and DeleteLuminaryDialog
 * [POS]: Shared avatar badge and modal dialogs for 「群星闪耀时（Luminaries）」
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  addManualLuminaryItem,
  createCustomLuminary,
  deleteCustomLuminary,
  luminaryAddingItem,
  luminaryCreating,
} from "../store/luminaries";
import type { LuminaryDomain, LuminaryMediaType, LuminaryTab } from "../types";
import { t } from "../utils/i18n";
import { Check, Link2, Trash2, UserPlus } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const AVATAR_TONES = [
  { bg: "bg-amber-500/12 dark:bg-amber-400/15", text: "text-amber-800 dark:text-amber-300" },
  { bg: "bg-sky-500/12 dark:bg-sky-400/15", text: "text-sky-800 dark:text-sky-300" },
  { bg: "bg-emerald-500/12 dark:bg-emerald-400/15", text: "text-emerald-800 dark:text-emerald-300" },
  { bg: "bg-rose-500/12 dark:bg-rose-400/15", text: "text-rose-800 dark:text-rose-300" },
  { bg: "bg-indigo-500/12 dark:bg-indigo-400/15", text: "text-indigo-800 dark:text-indigo-300" },
] as const;

function pickAvatarTone(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

export function LuminaryAvatar(props: {
  id: string;
  name: string;
  avatarUrl?: string | null;
  size?: number;
}) {
  const brokenUrl = signal<string | null>(null);
  const sz = props.size ?? 44;
  const tone = pickAvatarTone(props.id || props.name || "L");
  const initial = (props.name || "?").trim().slice(0, 1).toUpperCase();
  const fontSize = sz <= 22 ? 10 : sz <= 46 ? 17 : 24;

  return (
    <View
      class={`rounded-full overflow-hidden items-center justify-center border border-border/70 ${tone.bg}`}
      style={{ width: sz, height: sz, flexShrink: 0 }}
    >
      <If
        when={Boolean(props.avatarUrl) && brokenUrl() !== props.avatarUrl}
        else={
          <Text class={`font-semibold ${tone.text}`} style={{ fontSize }}>
            {initial}
          </Text>
        }
      >
        <Image
          src={props.avatarUrl!}
          style={{ width: sz, height: sz }}
          class="object-cover"
          onError={() => brokenUrl.set(props.avatarUrl ?? null)}
        />
      </If>
    </View>
  );
}

const DOMAIN_OPTIONS: { id: LuminaryDomain; labelKey: "luminaries.domainAiTech" | "luminaries.domainBusinessInvest" | "luminaries.domainBuildersThinkers" | "luminaries.domainLeadershipState" }[] = [
  { id: "ai-tech", labelKey: "luminaries.domainAiTech" },
  { id: "business-invest", labelKey: "luminaries.domainBusinessInvest" },
  { id: "builders-thinkers", labelKey: "luminaries.domainBuildersThinkers" },
  { id: "leadership-state", labelKey: "luminaries.domainLeadershipState" },
];

export function CreateLuminaryDialog(props: {
  open: () => boolean;
  onClose: () => void;
}) {
  const name = signal("");
  const nameEn = signal("");
  const tagline = signal("");
  const domain = signal<LuminaryDomain>("builders-thinkers");
  const autoDiscover = signal(true);

  effect(() => {
    if (props.open()) {
      name.set("");
      nameEn.set("");
      tagline.set("");
      domain.set("builders-thinkers");
      autoDiscover.set(true);
    }
  });

  const canSubmit = () => name().trim().length > 0 && !luminaryCreating();

  async function submit() {
    if (!canSubmit()) return;
    const created = await createCustomLuminary({
      name: name().trim(),
      nameEn: nameEn().trim() || undefined,
      tagline: tagline().trim() || undefined,
      domain: domain(),
      autoDiscover: autoDiscover(),
    });
    if (created) props.onClose();
  }

  return (
    <SipDialog
      open={props.open}
      onClose={() => {
        if (!luminaryCreating()) props.onClose();
      }}
      closeDisabled={luminaryCreating}
      title={() => t("luminaries.createTitle")}
      subtitle={() => t("luminaries.createSubtitle")}
      titleIcon={UserPlus}
      size="sm"
      testID="luminary-create-dialog"
      footerRight={
        <>
          <SipButton
            testID="luminary-create-cancel"
            variant="ghost"
            size="sm"
            label={() => t("luminaries.cancel")}
            disabled={luminaryCreating}
            onPress={props.onClose}
          />
          <SipButton
            testID="luminary-create-submit"
            variant="primary"
            size="sm"
            label={() => t("luminaries.createSubmit")}
            loadingLabel={t("luminaries.createSubmitting")}
            loading={luminaryCreating}
            disabled={() => !name().trim()}
            onPress={() => void submit()}
          />
        </>
      }
    >
      <View class="gap-3.5 py-1">
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.createName")}</Text>
          <View class="rounded-lg border border-border bg-background px-3" style={{ height: 36, justifyContent: "center" }}>
            <Input
              testID="luminary-create-name-input"
              value={name()}
              placeholder={t("luminaries.createNamePlaceholder")}
              onChange={(e) => name.set(e.value)}
              onSubmit={() => void submit()}
              class="w-full text-[13.5px] text-foreground"
            />
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.createNameEn")}</Text>
          <View class="rounded-lg border border-border bg-background px-3" style={{ height: 36, justifyContent: "center" }}>
            <Input
              testID="luminary-create-name-en-input"
              value={nameEn()}
              placeholder={t("luminaries.createNameEnPlaceholder")}
              onChange={(e) => nameEn.set(e.value)}
              class="w-full text-[13.5px] text-foreground"
            />
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.createTagline")}</Text>
          <View class="rounded-lg border border-border bg-background px-3" style={{ height: 36, justifyContent: "center" }}>
            <Input
              testID="luminary-create-tagline-input"
              value={tagline()}
              placeholder={t("luminaries.createTaglinePlaceholder")}
              onChange={(e) => tagline.set(e.value)}
              class="w-full text-[13.5px] text-foreground"
            />
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.createDomain")}</Text>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={DOMAIN_OPTIONS}>
              {(opt) => {
                const active = () => domain() === opt().id;
                return (
                  <View
                    role="button"
                    accessibilityState={{ selected: active() }}
                    onPress={() => domain.set(opt().id)}
                    style={{ cursor: "pointer", height: 28 }}
                    class={
                      active()
                        ? "rounded-full border border-transparent bg-primary px-3 items-center justify-center active:opacity-75"
                        : "rounded-full border border-border bg-card px-3 items-center justify-center hover:bg-accent active:opacity-75"
                    }
                  >
                    <Text class={active() ? "text-[12px] font-medium text-primary-foreground" : "text-[12px] text-muted-foreground"}>
                      {t(opt().labelKey)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
        <View
          role="button"
          accessibilityState={{ selected: autoDiscover() }}
          onPress={() => autoDiscover.set(!autoDiscover())}
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 hover:bg-muted/70 active:opacity-80"
        >
          <View
            style={{ width: 16, height: 16, flexShrink: 0 }}
            class={
              autoDiscover()
                ? "rounded items-center justify-center bg-primary"
                : "rounded items-center justify-center border border-border bg-background"
            }
          >
            <If when={autoDiscover()}>
              <View class="items-center justify-center">
                <Text class="text-[10px] font-bold text-primary-foreground">✓</Text>
              </View>
            </If>
          </View>
          <Text class="text-[12px] text-foreground/85 flex-1 min-w-0">
            {t("luminaries.createAutoDiscover")}
          </Text>
        </View>
      </View>
    </SipDialog>
  );
}

const MEDIA_TYPES: { id: LuminaryMediaType; labelKey: "luminaries.typeVideo" | "luminaries.typePodcast" | "luminaries.typeArticle" | "luminaries.typeBook" }[] = [
  { id: "video", labelKey: "luminaries.typeVideo" },
  { id: "podcast", labelKey: "luminaries.typePodcast" },
  { id: "article", labelKey: "luminaries.typeArticle" },
  { id: "book", labelKey: "luminaries.typeBook" },
];

export function AddLuminaryItemDialog(props: {
  open: () => boolean;
  personId: string;
  personName: string;
  defaultTab?: LuminaryTab;
  onClose: () => void;
}) {
  const url = signal("");
  const title = signal("");
  const tab = signal<LuminaryTab>(props.defaultTab ?? "firsthand");
  const mediaType = signal<LuminaryMediaType>("article");
  const whyWatch = signal("");

  effect(() => {
    if (props.open()) {
      url.set("");
      title.set("");
      tab.set(props.defaultTab ?? "firsthand");
      mediaType.set("article");
      whyWatch.set("");
    }
  });

  function detectTypeFromUrl(val: string) {
    const low = val.toLowerCase();
    if (/youtube\.com|youtu\.be|bilibili\.com|ted\.com/.test(low)) {
      mediaType.set("video");
    } else if (/podcasts\.apple|xiaoyuzhoufm|acquired\.fm|founderspodcast|spotify\.com\/episode/.test(low)) {
      mediaType.set("podcast");
    } else if (/openlibrary\.org|goodreads\.com|douban\.com\/subject/.test(low)) {
      mediaType.set("book");
    }
  }

  async function submit() {
    if (!url().trim() || !title().trim() || luminaryAddingItem()) return;
    const ok = await addManualLuminaryItem({
      personId: props.personId,
      tab: tab(),
      mediaType: mediaType(),
      title: title().trim(),
      url: url().trim(),
      whyWatch: whyWatch().trim() || undefined,
    });
    if (ok) props.onClose();
  }

  return (
    <SipDialog
      open={props.open}
      onClose={() => {
        if (!luminaryAddingItem()) props.onClose();
      }}
      closeDisabled={luminaryAddingItem}
      title={() => t("luminaries.addItemTitle", { name: props.personName })}
      titleIcon={Link2}
      size="sm"
      testID="luminary-add-item-dialog"
      footerRight={
        <>
          <SipButton
            variant="ghost"
            size="sm"
            label={() => t("luminaries.cancel")}
            disabled={luminaryAddingItem}
            onPress={props.onClose}
          />
          <SipButton
            testID="luminary-add-item-submit"
            variant="primary"
            size="sm"
            label={() => t("luminaries.addItemSubmit")}
            loadingLabel={t("luminaries.addItemSubmitting")}
            loading={luminaryAddingItem}
            disabled={() => !url().trim().startsWith("http") || !title().trim()}
            onPress={() => void submit()}
          />
        </>
      }
    >
      <View class="gap-3 py-1">
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.addItemUrl")}</Text>
          <View class="rounded-lg border border-border bg-background px-3" style={{ height: 36, justifyContent: "center" }}>
            <Input
              testID="luminary-add-item-url"
              value={url()}
              placeholder={t("luminaries.addItemUrlPlaceholder")}
              onChange={(e) => {
                url.set(e.value);
                detectTypeFromUrl(e.value);
              }}
              class="w-full text-[13.5px] text-foreground"
            />
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.addItemTitleField")}</Text>
          <View class="rounded-lg border border-border bg-background px-3" style={{ height: 36, justifyContent: "center" }}>
            <Input
              testID="luminary-add-item-title"
              value={title()}
              placeholder={t("luminaries.addItemTitlePlaceholder")}
              onChange={(e) => title.set(e.value)}
              class="w-full text-[13.5px] text-foreground"
            />
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.addItemTab")}</Text>
          <View class="flex-row gap-2">
            {(["firsthand", "observer"] as const).map((tid) => {
              const active = () => tab() === tid;
              return (
                <View
                  role="button"
                  accessibilityState={{ selected: active() }}
                  onPress={() => tab.set(tid)}
                  style={{ cursor: "pointer", height: 28 }}
                  class={
                    active()
                      ? "rounded-full bg-primary px-3 items-center justify-center active:opacity-75"
                      : "rounded-full border border-border bg-card px-3 items-center justify-center hover:bg-accent active:opacity-75"
                  }
                >
                  <Text class={active() ? "text-[12px] font-medium text-primary-foreground" : "text-[12px] text-muted-foreground"}>
                    {t(tid === "firsthand" ? "luminaries.tabFirsthand" : "luminaries.tabObserver")}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.addItemType")}</Text>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={MEDIA_TYPES}>
              {(mt) => {
                const active = () => mediaType() === mt().id;
                return (
                  <View
                    role="button"
                    accessibilityState={{ selected: active() }}
                    onPress={() => mediaType.set(mt().id)}
                    style={{ cursor: "pointer", height: 28 }}
                    class={
                      active()
                        ? "rounded-full bg-primary px-3 items-center justify-center active:opacity-75"
                        : "rounded-full border border-border bg-card px-3 items-center justify-center hover:bg-accent active:opacity-75"
                    }
                  >
                    <Text class={active() ? "text-[12px] font-medium text-primary-foreground" : "text-[12px] text-muted-foreground"}>
                      {t(mt().labelKey)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[12.5px] font-medium text-foreground">{t("luminaries.addItemWhy")}</Text>
          <View class="rounded-lg border border-border bg-background px-3" style={{ height: 36, justifyContent: "center" }}>
            <Input
              testID="luminary-add-item-why"
              value={whyWatch()}
              placeholder={t("luminaries.addItemWhyPlaceholder")}
              onChange={(e) => whyWatch.set(e.value)}
              class="w-full text-[13.5px] text-foreground"
            />
          </View>
        </View>
      </View>
    </SipDialog>
  );
}

export function DeleteLuminaryDialog(props: {
  open: () => boolean;
  personId: string;
  personName: string;
  onClose: () => void;
}) {
  const busy = signal(false);
  return (
    <SipDialog
      open={props.open}
      onClose={() => {
        if (!busy()) props.onClose();
      }}
      closeDisabled={busy}
      role="alertdialog"
      title={() => t("luminaries.deletePersonTitle")}
      titleIcon={Trash2}
      size="sm"
      testID="luminary-delete-dialog"
      footerRight={
        <>
          <SipButton
            variant="ghost"
            size="sm"
            label={() => t("luminaries.cancel")}
            disabled={busy}
            onPress={props.onClose}
          />
          <SipButton
            testID="luminary-delete-confirm"
            variant="danger"
            size="sm"
            label={() => t("luminaries.confirmDelete")}
            loading={busy}
            onPress={() => {
              void (async () => {
                busy.set(true);
                try {
                  const ok = await deleteCustomLuminary(props.personId);
                  if (ok) props.onClose();
                } finally {
                  busy.set(false);
                }
              })();
            }}
          />
        </>
      }
    >
      <Text class="text-[13px] leading-[20px] text-muted-foreground py-1">
        {t("luminaries.deletePersonDesc", { name: props.personName })}
      </Text>
    </SipDialog>
  );
}

export const _checkUnusedIconRef = Check;
