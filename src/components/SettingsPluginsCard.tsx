/**
 * [INPUT]: settingAnchor, appStore (selectChannel), pluginStore (installedPlugins, refreshInstalledPluginsQuietly), SipButton, Icons
 * [OUTPUT]: exports SettingsPluginsCard — entry card inside Settings › 外部连接 linking to the desktop Plugin Marketplace and AI Agent Studio
 * [POS]: Mounted inside SettingsIntegrationsPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { selectChannel } from "../store/appStore";
import { installedPlugins, refreshInstalledPluginsQuietly } from "../store/pluginStore";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Code2, Ico, Layers } from "./Icons";
import { settingAnchor } from "./SettingsJump";
import { SipButton } from "./SipButton";

export function SettingsPluginsCard() {
  void refreshInstalledPluginsQuietly();

  return (
    <View
      testID="settings-target-plugins"
      ref={settingAnchor("plugins")}
      class="rounded-2xl border border-border bg-card p-5 gap-3.5"
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Ico icon={Layers} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">{t("plugins.settingsCard.title")}</Text>
        </View>
        <Text class="text-[11.5px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
          {t("plugins.settingsCard.installedBadge", { count: installedPlugins().length })}
        </Text>
      </View>

      <Text class="text-[12.5px] text-muted-foreground leading-relaxed">
        {t("plugins.settingsCard.desc")}
      </Text>

      <View class="flex-row flex-wrap items-center gap-2">
        <SipButton
          testID="settings-open-plugins-btn"
          variant="primary"
          icon={Layers}
          label={t("plugins.settingsCard.openMarket")}
          onPress={() => void selectChannel({ mode: "plugins", tab: "browse", label: t("plugins.title") })}
        />
        <SipButton
          testID="settings-open-plugins-build-btn"
          variant="secondary"
          icon={Code2}
          label={t("plugins.settingsCard.openBuild")}
          onPress={() => void selectChannel({ mode: "plugins", tab: "build", label: t("plugins.title") })}
        />
      </View>
    </View>
  );
}
