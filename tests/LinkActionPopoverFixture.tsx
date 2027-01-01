/**
 * [INPUT]: 依赖 nsh 原语、Window 与 ../src/components/LinkActionPopover
 * [OUTPUT]: 提供隔离挂载 LinkActionPopover 的无副作用测试夹具
 * [POS]: 供 LinkActionPopover.test.tsx 验证轻纸链接气泡卡渲染、加载锁止与回调闭环
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { LinkActionPopover } from "../src/components/LinkActionPopover";

function App() {
  const visible = signal(true);
  const status = signal("idle");
  const url = () => "https://deepmind.google/models/gemini/overview";

  return (
    <Window id="main" title="LinkActionPopover Fixture" defaultSize={{ width: 480, height: 460 }}>
      <View class="flex-1 bg-background p-6 gap-4">
        <Text testID="fixture-status">{status()}</Text>
        <View
          testID="reopen-popover"
          role="button"
          onPress={() => visible.set(true)}
        >
          <Text>重新打开</Text>
        </View>
        <If when={visible()}>
          <LinkActionPopover
            url={url}
            onClose={() => visible.set(false)}
            onClipAndOpen={async (target) => {
              await new Promise((r) => setTimeout(r, 380));
              status.set(`clipOpen:${target}`);
            }}
            onClipBackground={(target) => status.set(`clipBg:${target}`)}
            onOpenOriginal={(target) => status.set(`open:${target}`)}
            onCopyLink={(target) => status.set(`copy:${target}`)}
            onAiQuickRead={async (target) => {
              await new Promise((r) => setTimeout(r, 380));
              status.set(`ai:${target}`);
            }}
          />
        </If>
      </View>
    </Window>
  );
}

mount(() => <App />);
