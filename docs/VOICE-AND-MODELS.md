# Sip 朗读与自定义模型配置

本指南适用于朗读设置中已显示 DeepSeek 双音色的版本。

## 第一次试听

1. 在手机或 iPad 上打开「设置 → 朗读声音」。在电脑的设置中搜索「朗读引擎」。
2. 选择 DeepSeek，查看「朗读密钥」下的提示。已配置官方模型或转写密钥时，可直接试听。要独立计费或单独管理权限，可另建密钥并保存到朗读设置。
3. 选择 Stella（海星，女声）或 Tide（暗潮，男声）。手机和平板点「试听当前声音」，电脑点音色即可试听。
4. 回到文章，点朗读。在手机和平板上确认接收正文的云服务和发送范围。

同时保存多把 DeepSeek 密钥时，默认优先使用朗读专用密钥。切到「复用已有密钥」后，优先用官方模型密钥，其次用转写密钥。切换不会删除专用密钥。

云端会收到待合成的文字，试听例句也可能计费。不希望正文发到云端时，选「本机朗读」中的系统语音，或在支持的设备上下载 M5。

## 去哪里申请密钥

先在对应平台登录，检查语音合成权限与可用额度。把密钥填入应用内的密钥框。请勿把密钥放进服务地址、截图或反馈内容。

| 朗读引擎 | 开通入口 | 使用说明 |
| --- | --- | --- |
| DeepSeek | [创建 API Key](https://platform.deepseek.com/api_keys) | [音色和计费](https://api-docs.deepseek.com/zh-cn/guides/tts/) |
| 豆包 | [火山引擎语音控制台](https://console.volcengine.com/speech/new/setting/apikeys?ResourceID=volc.seedicl.default&projectName=default) | [开通语音服务](https://docs.volcengine.com/docs/doubao-voice/console-guidance?lang=zh)。在同一项目开通语音合成 2.0，使用语音 API Key。方舟大模型密钥不能代替语音密钥。 |
| OpenAI | [创建项目密钥](https://platform.openai.com/api-keys) | [语音合成](https://developers.openai.com/api/docs/guides/text-to-speech/)。使用 API 项目额度。 |
| 小米 MiMo | [开放平台控制台](https://mimo.mi.com/platform/console) | [语音合成](https://mimo.mi.com/docs/zh-CN/api/audio/tts-post)。选择按量计费的密钥。 |
| 硅基流动（电脑） | [创建密钥](https://cloud.siliconflow.cn/account/ak) | [模型及音色](https://docs.siliconflow.cn/docs/userguide/capabilities/text-to-speech) |
| 通义（电脑） | [百炼控制台](https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key) | [Qwen-TTS](https://help.aliyun.com/zh/model-studio/qwen-tts) |
| MiniMax（电脑） | [创建密钥](https://platform.minimax.cn/console/keys) | [使用指南](https://platform.minimax.cn/docs/guides/quickstart) |
| ElevenLabs（电脑） | [创建密钥](https://elevenlabs.io/app/api/api-keys) | [语音合成](https://elevenlabs.io/docs/eleven-api/guides/cookbooks/text-to-speech) |

## 自定义模型选哪个协议

手机和平板打开「设置 → AI 与模型设置」，电脑在设置中搜索「自定义」。选择「自定义（OpenAI / Anthropic）」，按服务商文档选择协议。模型名与密钥都由接收请求的服务商提供。

| 服务商提供的接口 | 在 Sip 中选择 | 服务地址示例 |
| --- | --- | --- |
| Chat Completions | OpenAI 兼容 | `https://example.com/v1` |
| Messages | Anthropic | `https://example.com/v1/messages` |

示例域名仅作格式说明。Anthropic 还支持根地址和以 `/v1` 结尾的地址。直连 Claude 可用 [Anthropic 控制台](https://platform.claude.com/settings/keys) 和 [Messages 文档](https://platform.claude.com/docs/en/api/messages/create)。

确认服务地址后再填密钥。换到另一站点时重新填写对应的密钥。若服务商没有开放模型列表，可手填完整模型名。点「测试连接」会保存当前配置并发出测试请求。确认成功后，再按需设为默认。

## 试听失败时

- 试听按钮不可用时，先确认当前引擎显示密钥已就绪。已有模型密钥但没有出现复用提示时，检查该模型使用的服务地址。
- 返回 401 或 403 时，检查密钥是否有效、项目是否匹配、语音服务是否开通。
- 返回 429 时，查看服务商的请求频率限制和账户额度，稍后再试。
