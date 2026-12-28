/**
 * [INPUT]: bookStore 提供本地书目、微信读书快照和原书校验。sipApi 逐项写入书单。
 * [OUTPUT]: desk、Jacket、lookup 和 openVolume 连接桌面书架与书库。
 * [POS]: 保存当前查书上下文。离开查书页即拒绝迟到的关联请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, openUrl } from 'nsh'
import { sipApi } from './api/client'
import {
  books,
  reloadBooks,
  weReadBooks,
  openBookReader,
  shelfDiscoverOpen,
  verifyBookFile,
  scheduleWebDavAutoSync,
} from './store/bookStore'
import { notify } from './store/appStore'
import { t } from './utils/i18n'
import { activeThemePalette } from './utils/tokens'
import { organize, localKey, privateKey, type Receipt, type Volume } from './shelfPlan'
import { ShelfCover } from './components/ShelfGrid'
import { shelfSource, shelves, updateQuery } from './components/shelfSession'
export const compact = true
export const word = (key: string) => t(('shelfPlan.' + key) as 'shelfPlan.home')
export function colors() {
  const p = activeThemePalette()
  return { ink: p.ink, sub: p.muted, paper: p.paper, line: p.border, wash: p.card, accent: p.accentText }
}
export const desk = organize(
  async (body) => {
    const r = await sipApi.shelfLists<Receipt>(body)
    if (body.changes) scheduleWebDavAutoSync()
    return r
  },
  () => [
    ...books().map((b) => ({
      key: localKey(b.id, b.fileHash),
      id: b.id,
      get title() {
        return b.title
      },
      author: b.author || word('unknown'),
      added: b.addedAt,
      info: [(b.format || '').toUpperCase(), b.publisher, b.language, b.fileName].filter(Boolean).join(' · '),
      cloud: b.syncStatus === 'cloud_only',
      done: b.status === 'finished',
    })),
    ...weReadBooks().map((b) => ({
      key: privateKey(b.bookId),
      wx: true,
      id: b.bookId,
      get title() {
        return b.title
      },
      author: b.author || word('unknown'),
      info: word('wx') + ' · ' + b.readingProgress + '%',
      added: 0,
      done: b.finishReading,
    })),
  ],
)
const bookMap = computed(() => new Map(books().map((b) => [localKey(b.id, b.fileHash), b])))
const wxMap = computed(() => new Map(weReadBooks().map((b) => [privateKey(b.bookId), b])))
export function Jacket(p: { b: Volume; size: number }) {
  const entry = () => bookMap().get(p.b.key) || wxMap().get(p.b.key)
  return <If when={entry()}>{(b) => <ShelfCover book={b()} width={p.size} />}</If>
}
export function openVolume(b: Volume) {
  void openBookReader(b.id, { beforeNavigate: () => true })
}
export async function confirmLocal(origin: string, b: Volume) {
  try {
    const detail = await sipApi.getBookDetail(b.id)
    if (detail.book.id !== b.id || localKey(b.id, detail.book.fileHash) !== b.key) throw new Error(word('again'))
    await verifyBookFile(detail)
    if (desk.mode() !== 'local' || desk.focus() !== origin || !desk.index().get(origin)?.wx) return false
    if (b.cloud) await reloadBooks()
    if (desk.mode() !== 'local' || desk.focus() !== origin) return false
    return await desk.bind(origin, b.key)
  } catch (e) {
    desk.error.set(String(e))
    return false
  }
}
export function original(b: Volume) {
  updateQuery(shelves.weread, '')
  shelfSource.set('weread')
  shelves.weread.notes.set(b.id)
  desk.show('home')
}
const overviewLinks = new Map<string, string[]>()
export function rememberLinks(b: Volume, reader?: string, detail?: string) {
  overviewLinks.set(b.key, [reader || '', detail || ''])
}
export function external(b: Volume) {
  const book = wxMap().get(b.key)
  const url = [...(overviewLinks.get(b.key) || []), book?.readerLink, book?.deepLink].find((u) =>
    u?.startsWith('https://weread.qq.com/'),
  )
  return url ? () => void openUrl(url).catch((e) => notify(String(e), 'error')) : undefined
}
export function favoriteBook(_b: Volume): { label: string; hit: () => void } | undefined {
  return undefined
}
export const intent = signal<Volume | null>(null)
export function lookup(b: Volume) {
  intent.set(b)
  shelfDiscoverOpen.set(true)
}
export async function linkEdition(origin: Volume, id: string) {
  if (intent() !== origin || !shelfDiscoverOpen() || !wxMap().has(origin.key)) return
  const detail = await sipApi.getBookDetail(id)
  if (detail.book.id !== id) throw new Error(word('empty'))
  await verifyBookFile(detail)
  if (intent() !== origin || !shelfDiscoverOpen() || !wxMap().has(origin.key)) return
  if (!(await desk.bind(origin.key, localKey(id, detail.book.fileHash)))) throw new Error(desk.error() || word('again'))
  if (intent() === origin) {
    shelfDiscoverOpen.set(false)
    intent.set(null)
    desk.show('home')
    notify(word('linked') + ' · ' + detail.book.title)
    await openBookReader(id, { beforeNavigate: () => true })
  }
}
