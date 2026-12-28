/**
 * [INPUT]: 合成的 Mac 设置数据和五音色测试包目录。
 * [OUTPUT]: 显示已保存的高亮偏好。记录点击后传给试听与保存接口的实际音色。
 * [POS]: TtsUnified 直接挂载真实设置面板。不读用户偏好，不产生声音。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { sipApi } from "../src/api/client";
import { SettingsTtsSection } from "../src/components/SettingsVoicePanel";
import { sipSettings, unifiedSettings } from "../src/store/appStore";
import { applySipUiLanguage } from "../src/utils/i18n";
import type { UnifiedSettings } from "../src/types";

applySipUiLanguage("zh-CN");
const data: UnifiedSettings = {
  sip: sipSettings(), providers: [], asrPresets: [], localModels: [],
  subcast: { ttsEngine: "edge", ttsVoice: "zh-CN-YunxiNeural" },
  ttsPresets: ["m5", "edge"].map(id => ({
    id, name: id, protocol: id, voice: id === "m5" ? "joe" : "zh-CN-YunxiNeural",
    group: id === "m5" ? "local" : "cloud", baseUrl: "", model: "", needsKey: false, hasKey: false,
  })),
};
unifiedSettings.set(data);
const preview = signal("");
sipApi.saveSettings = async patch => ({ ...data, ...patch });
sipApi.ttsPreview = async req => {
  preview.set(req.engine + "/" + req.voice);
  return new Promise<never>(() => {});
};
mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 880, height: 740 }}>
    <View class="flex-1 gap-2">
      <Text>{`saved:${unifiedSettings()?.subcast.ttsEngine}/${unifiedSettings()?.subcast.ttsVoice}`}</Text>
      <Text>{`highlight:${unifiedSettings()?.subcast.sipSpeechHighlight !== false}`}</Text>
      <Text>{`preview:${preview()}`}</Text>
      <SettingsTtsSection />
    </View>
  </Window>
));
