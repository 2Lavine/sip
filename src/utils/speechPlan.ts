/**
 * [INPUT]: 未改写的显示文本和朗读引擎。
 * [OUTPUT]: 朗读文本与原文短句的安全断点。
 * [POS]: Mac 与移动端共用。替换只作用于语音，不改书页坐标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const digits = "零一二三四五六七八九"
const spell = (s: string) => s.replace(/[0-9]/g, d => digits[+d])
function cardinal(s: string): string {
  if (s.length > 12 || s.startsWith("0")) return spell(s)
  let out = "", gap = false
  for (let i = 0; i < s.length; i++) {
    const pos = s.length - 1 - i
    const digit = +s[i]
    if (digit) {
      if (gap && out) out += "零"
      if (digit !== 1 || out || pos % 4 !== 1) out += digits[digit]
      out += ["", "十", "百", "千"][pos % 4]
    }
    gap = !digit
    if (pos && pos % 4 === 0 && +s.slice(Math.max(0, i - 3), i + 1)) out += pos === 8 ? "亿" : "万"
  }
  return out
}

const units: Record<string, string> = {
  kg:"千克", km:"公里", cm:"厘米", mm:"毫米", ml:"毫升", "°C":"摄氏度", "℃":"摄氏度",
  GB:"吉字节", MB:"兆字节", TB:"太字节", GHz:"吉赫兹", MHz:"兆赫兹", Hz:"赫兹",
}
const words: Record<string, string> = { AI:"AI", README:"Read Me", ChatGPT:"Chat G P T", OpenAI:"Open A I" }
const acronym = /^(AI|API|PDF|CPU|GPU|USB|GPT|HTTP|HTTPS|TTS|ASR|HTML|CSS|SDK|URL|DNS|VPN|RSS|LLM|SSD|SQL|TCP|SSH|NLP|IP|VR|AR|UI|UX|ID|BBC|CEO|CTO|PC|IT)$/
const token = /1[3-9]\d[- ]\d{4}[- ]\d{4}|(?:https?:\/\/|www\.)[^\s<>，。？！；]+|[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]+|[0-9]{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[:：]\d\d(?:[:：]\d\d)?|[vV]?\d+(?:\.\d+){2,}|[vV]\d+\.\d+|[¥￥$]?[-+−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[%％]|[ \t]?(?:kg|km|cm|mm|ml|°C|℃|GB|MB|TB|GHz|MHz|Hz)(?![a-zA-Z]))?|[a-zA-Z]+(?:['’-][a-zA-Z]+)*(?:-?\d+(?:\.\d+)*)?|[^]/gu

function numberText(raw: string, before: string, after: string) {
  if (/^1[3-9]\d[- ]/.test(raw)) return spell(raw.replace(/[- ]/g,""))
  if (/^\d{4}[-/]/.test(raw)) {
    const [y,m,d] = raw.split(/[-/]/)
    if (+m < 1 || +m > 12 || +d < 1 || +d > 31) return raw
    return spell(y)+"年"+cardinal(String(+m))+"月"+cardinal(String(+d))+"日"
  }
  if (/[:：]/.test(raw)) {
    const [h,m,s] = raw.split(/[:：]/)
    if (+h > 23 || +m > 59 || +(s || 0) > 59) return raw
    return cardinal(String(+h))+"点"+(+m || s ? cardinal(m)+"分" : "整")+(s ? cardinal(s)+"秒" : "")
  }
  if (/^[vV]/.test(raw) || raw.split(".").length > 2)
    return raw.replace(/^[vV]/,/版本\s*$/.test(before) ? "" : "版本").split(".").map(spell).join("点")
  const match = raw.replace(/,/g,"").match(/^([¥￥$]?)([-+−]?)(\d+)(?:\.(\d+))?\s*(.*)$/)
  if (!match) return raw
  const [,currency,sign,whole,decimal,unit] = match
  const byDigit = whole.length >= 11 || (whole.length === 4 && /^年/.test(after)) ||
    /(?:电话|手机|号码|编号|邮编|验证码|尾号|账号|单号)[是为：:\s]*$/.test(before)
  const prefix = sign === "+" ? "正" : sign ? (/\d$/.test(before) ? "到" : "负") : ""
  return prefix + (unit === "%" || unit === "％" ? "百分之" : "") +
    (byDigit ? spell(whole) : cardinal(whole)) + (decimal ? "点"+spell(decimal) : "") +
    (units[unit] || "") + (currency && !/^(美元|元)/.test(after) ? currency === "$" ? "美元" : "元" : "")
}

export function speechPlan(text:string, engine="") {
  const m5 = engine === "m5"
  const zh = /[\u3400-\u9fff]/.test(text) && !/[ぁ-ヿ]/.test(text)
  const folded = zh ? text.replace(/[０-９Ａ-Ｚａ-ｚ．％]/g,c => String.fromCharCode(c.charCodeAt(0)-65248)) : text
  let spoken = ""
  for (const m of folded.matchAll(token)) {
    const raw = m[0], start = m.index!, end = start + raw.length
    const before = folded.slice(Math.max(0,start-16),start), after = folded.slice(end,end+12)
    let say = raw
    if (zh && !/[@]|^(https?:\/\/|www\.)/.test(raw)) {
      if (/^[¥￥$+−\d-]|^[vV]\d/.test(raw) && /\d/.test(raw)) {
        say = numberText(raw,before,after)
      } else if (/^[a-zA-Z]/.test(raw)) {
        if (raw === "AI" && (engine === "system" || engine === "macos")) say = "A I"
        if (m5) {
          const model = raw.match(/^([A-Za-z]+)-?(\d+(?:\.\d+)*)$/)
          const name = model?.[1] ?? raw
          say = Object.prototype.hasOwnProperty.call(words,name) ? words[name] : acronym.test(name) ? name.split("").join(" ") : name
          if (model) say += (/^[A-Z]$/.test(name) ? "，" : " ") + numberText(model[2],"","")
          if (name === "PDF" && /^\s*文件/.test(after)) say += "，"
        }
        if (/[\u3400-\u9fff]$/.test(before)) say = " "+say
        if (/^[\u3400-\u9fff]/.test(after) && !say.endsWith("，") && !(m5 && /^[A-Z]\d+$/.test(raw))) say += " "
      }
    }
    spoken += say
  }
  return {spoken: m5 && zh ? spoken.replace(/，\s+文件/g,"，文件") : spoken}
}

// 只缩短本次分段。超长连续串仍须前进，避免死循环。
export function speechCut(text:string, limit:number) {
  if (limit <= 0) return 0
  const part = text.slice(0,limit+1)
  const stop = /[。！？!?；;\n]+[”’"」』）)]*|\.(?=\s|$)/u.exec(part)
  if (stop && stop.index + stop[0].length <= limit) return stop.index + stop[0].length
  if (text.length <= limit) return text.length
  const safe = (n:number) => /[\ud800-\udbff]/.test(text[n-1]) ? n-1 : n
  let n = safe(limit)
  const pair = text.slice(n-1,n+1)
  if (/^[A-Za-z0-9.,:/%+_-]{2}$/.test(pair)) {
    const word = text.slice(0,n).match(/[A-Za-z0-9.,:/%+_-]+$/)?.[0]
    if (word && word.length < n) n -= word.length
  }
  return n || Math.max(2,limit)
}
