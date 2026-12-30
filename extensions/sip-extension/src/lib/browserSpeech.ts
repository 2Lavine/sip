/**
 * [INPUT]: 按句分段的正文、语速和浏览器 Web Speech API。
 * [OUTPUT]: 转发引擎提供的词边界。逐句选择语言，控制播放和取消。浏览器阻止自动播放时允许用户再次点击。
 * [POS]: 正文和选文共用同一页的语音队列。不请求桌面端或扩展云端服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function speechLanguage(text: string, fallback: string) {
  if (/[\u3040-\u30ff]/.test(text)) return "ja-JP";
  if (/[\uac00-\ud7af]/.test(text)) return "ko-KR";
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = text.match(/[a-z]/gi)?.length ?? 0;
  if (han && latin < han * 2) return /^zh[-_]/i.test(fallback) ? fallback : "zh-CN";
  if (latin && /^(zh|ja|ko)(-|$)/i.test(fallback)) return "en-US";
  return fallback || "en-US";
}

interface Events {
  progress(index: number): void;
  ended(): void;
  failed(message: string): void;
  blocked?(): void;
  boundary?(index: number, size: number): void;
}

export function browserSpeech(lines: string[], rate: number, events: Events, start = 0) {
  const synth = window.speechSynthesis;
  let current: SpeechSynthesisUtterance | undefined;
  let pos = start;
  let stopped = false;
  let paused = false;

  function play() {
    if (stopped || paused || current) return;
    if (pos >= lines.length) return events.ended();
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      return events.failed("当前浏览器不支持语音朗读，请在扩展设置中选择其他朗读服务");
    }
    const line = new SpeechSynthesisUtterance(lines[pos]);
    current = line;
    line.lang = speechLanguage(lines[pos], document.documentElement.lang || navigator.language);
    line.rate = rate;
    line.onboundary = event => {
      if (current === line && event.name === "word") events.boundary?.(event.charIndex, event.charLength);
    };
    line.onend = () => {
      if (current !== line) return;
      current = undefined;
      pos++;
      play();
    };
    line.onerror = (event) => {
      if (current !== line) return;
      current = undefined;
      if (event.error === "not-allowed" && events.blocked) return events.blocked();
      events.failed("浏览器朗读失败，请检查系统语音包或在扩展设置中选择其他朗读服务");
    };
    events.progress(pos);
    try {
      synth.speak(line);
    } catch {
      current = undefined;
      events.failed("浏览器朗读不可用，请在扩展设置中选择其他朗读服务");
    }
  }
  return {
    play,
    pause() {
      paused = true;
      if (current) synth.pause();
    },
    resume() {
      paused = false;
      if (current) synth.resume();
      else play();
    },
    stop() {
      stopped = true;
      if (!current) return;
      current = undefined;
      synth.cancel();
      if (paused) synth.resume();
    },
  };
}
