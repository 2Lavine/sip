/**
 * [INPUT]: X 网页、本地偏好、后台通讯录接口与页面钩子转发的浏览量。
 * [OUTPUT]: 在 document_start 注入只读钩子；按设置启用浏览量、传播表现和常用 @，偏好变更即时生效。
 * [POS]: 只在 x.com / twitter.com 运行。拼音词典留在后台，本脚本保持轻量。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { matchesDomain, normalizeHost } from "../lib/domainRules";
import { getBrowserRuntime, loadSettings, sendBgMessage, watchSettings } from "../lib/storage";
import type { ExtSettings } from "../lib/types";
import type { XContact, XContactOp } from "../lib/xTools/contacts";
import { ARTICLE, currentOwner, readPost } from "../lib/xTools/dom";
import { XInteractionTracker } from "../lib/xTools/interactions";
import { XMentionPicker } from "../lib/xTools/mentionPicker";
import { XMomentum } from "../lib/xTools/momentum";
import { XViewCounts } from "../lib/xTools/viewCounts";

function injectHook(): void {
  const root = document.documentElement;
  if (!root || root.dataset.sipXHook === "1") return;
  root.dataset.sipXHook = "1";
  const getUrl = (getBrowserRuntime()?.runtime as { getURL?: (p: string) => string } | undefined)?.getURL;
  if (!getUrl) return;
  try {
    const script = document.createElement("script");
    script.src = getUrl("x-hook.js");
    script.async = false;
    script.onload = () => script.remove();
    (document.head ?? root).appendChild(script);
  } catch {
    // Safari 可能因网站 CSP 拦截。浏览量改从操作栏标签读取。
  }
}

async function contactOp<T>(op: XContactOp): Promise<T> {
  const res = await sendBgMessage<{ ok?: boolean; data?: T; error?: string }>({ type: "SIP_X_CONTACTS", ...op });
  if (!res?.ok) throw new Error(res?.error || "扩展已更新，请刷新 X 页面");
  return res.data as T;
}

const domReady = () =>
  document.readyState === "loading"
    ? new Promise<void>((resolve) => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }))
    : Promise.resolve();

export default defineContentScript({
  matches: ["*://x.com/*", "*://twitter.com/*", "*://mobile.x.com/*", "*://mobile.twitter.com/*"],
  runAt: "document_start",
  async main() {
    injectHook();
    const views = new Map<string, number>();
    const post = (type: string, extra: Record<string, unknown> = {}) =>
      window.postMessage({ source: "sip-x-tools", type, ...extra }, location.origin);
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        scan();
      }, 180);
    };
    window.addEventListener("message", (e) => {
      if (e.source !== window || e.data?.source !== "sip-x-hook" || e.data.type !== "VIEWS") return;
      const incoming = e.data.views;
      if (!incoming || typeof incoming !== "object") return;
      let changed = false;
      for (const [id, n] of Object.entries(incoming)) {
        if (!/^\d+$/.test(id) || typeof n !== "number" || !Number.isFinite(n) || views.get(id) === n) continue;
        if (views.size >= 5000 && !views.has(id)) views.delete(views.keys().next().value!);
        views.set(id, n);
        changed = true;
      }
      if (changed) schedule();
    });

    // -- 通讯录缓存：打开 @ 时即时筛选，不逐字请求后台。 --
    let owner = "";
    let contacts: XContact[] = [];
    let contactsOwner = "";
    let contactsLoad: Promise<XContact[]> | null = null;
    const seenProfiles = new Map<string, string>();
    const loadContacts = (who: string, force = false) => {
      if (!force && contactsOwner === who && contactsLoad) return contactsLoad;
      contactsOwner = who;
      contactsLoad = contactOp<XContact[]>({ op: "list", owner: who }).then(
        (list) => {
          if (contactsOwner === who) contacts = list;
          return list;
        },
        (e) => {
          contactsLoad = null;
          throw e;
        },
      );
      return contactsLoad;
    };

    const picker = new XMentionPicker({
      list: (who) => loadContacts(who, true),
      use: (who, handle) => void contactOp({ op: "use", owner: who, handle }).catch(() => {}),
      manage: async () => {
        const res = await sendBgMessage<{ ok?: boolean; error?: string }>({ type: "SIP_OPEN_OPTIONS_X" });
        if (!res?.ok) throw new Error(res?.error || "无法打开扩展设置页");
      },
    });
    const tracker = new XInteractionTracker({
      interact: (who, kind, p) =>
        void contactOp({
          op: "interact",
          owner: who,
          kind,
          postId: p.id,
          contact: { handle: p.handle, displayName: p.displayName, avatar: p.avatar },
        })
          .then(() => loadContacts(who, true))
          .catch(() => {}),
    });
    const viewCounts = new XViewCounts(views, () => post("PROBE"));
    const momentum = new XMomentum(views);

    let settings: ExtSettings = await loadSettings();
    const active = () => settings.enabled && !matchesDomain(normalizeHost(location.hostname), settings.disabledDomains);
    let ticker: ReturnType<typeof setInterval> | null = null;

    function refreshProfiles(who: string): void {
      if (!contacts.length) return;
      const known = new Set(contacts.map((c) => c.handle));
      const updates: Array<{ handle: string; displayName: string; avatar: string }> = [];
      for (const article of document.querySelectorAll(ARTICLE)) {
        const p = readPost(article);
        if (!p || !known.has(p.handle)) continue;
        const stamp = `${p.displayName}|${p.avatar}`;
        if (seenProfiles.get(p.handle) === stamp) continue;
        seenProfiles.set(p.handle, stamp);
        const c = contacts.find((x) => x.handle === p.handle);
        if (c && (c.displayName !== p.displayName && p.displayName || c.avatar !== p.avatar && p.avatar)) {
          updates.push({ handle: p.handle, displayName: p.displayName, avatar: p.avatar });
        }
      }
      while (seenProfiles.size > 600) seenProfiles.delete(seenProfiles.keys().next().value!);
      if (updates.length) void contactOp({ op: "refresh", owner: who, items: updates.slice(0, 60) }).then(() => loadContacts(who, true)).catch(() => {});
    }

    function scan(): void {
      if (!document.body) return;
      viewCounts.scan();
      momentum.scan();
      picker.scan();
      if (!settings.xMentionsEnabled || !active()) return;
      const who = currentOwner();
      if (who !== owner) {
        owner = who;
        seenProfiles.clear();
        if (who) {
          void contactOp({ op: "observe", owner: who }).catch(() => {});
          void loadContacts(who).catch(() => {});
        }
      }
      if (who && contactsOwner === who) refreshProfiles(who);
    }

    function apply(): void {
      const on = active();
      viewCounts.setEnabled(on && settings.xViewCountsEnabled);
      momentum.setEnabled(on && settings.xMomentumEnabled);
      picker.setEnabled(on && settings.xMentionsEnabled);
      tracker.setEnabled(on && settings.xMentionsEnabled);
      const needViews = on && (settings.xViewCountsEnabled || settings.xMomentumEnabled);
      post("PAUSE", { paused: !needViews });
      if (needViews) post("ASK");
      if (ticker) clearInterval(ticker);
      // 传播表现需要隔一段时间再看一次同一条帖子。
      ticker = on && settings.xMomentumEnabled ? setInterval(scan, 60_000) : null;
      schedule();
    }

    await domReady();
    apply();
    watchSettings(() => {
      void loadSettings().then((next) => {
        settings = next;
        apply();
      });
    });
    const watched = `${ARTICLE},[contenteditable="true"],[data-testid="toolBar"],[role="dialog"],[data-testid="AppTabBar_Profile_Link"],[role="group"]`;
    const ours = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest?.(".sip-xv,.sip-xm,.sip-x-mention-host");
    new MutationObserver((records) => {
      for (const r of records) {
        if (ours(r.target)) continue;
        for (const n of r.addedNodes) {
          if (n.nodeType === 1 && ((n as Element).matches(watched) || (n as Element).querySelector(watched))) {
            schedule();
            return;
          }
        }
        if (r.type === "attributes") {
          schedule();
          return;
        }
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label"] });
  },
});
