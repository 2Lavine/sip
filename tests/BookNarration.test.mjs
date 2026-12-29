/**
 * [INPUT]: 阅读引擎的章节定位与朗读方法。合成 Foliate 位置和画布。
 * [OUTPUT]: 核对中途起读、跨章、末章与跳转失败的宿主消息。
 * [POS]: 用 Node 单测离线引擎。无需打开个人书库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../book-engine/src/sip-book-engine.js', import.meta.url), 'utf8')
const methods = source.slice(source.indexOf('  foliateSectionIndex('), source.indexOf('  extractSectionSentencesWithCfi('))
function reader(location, navigate) {
  const events = []
  const view = {
    lastLocation: location,
    book: { sections: Array(5) },
    renderer: { getContents: () => [{ index: view.lastLocation?.section?.current ?? location?.index }] },
    async goTo(index) {
      if (navigate) return navigate(index)
      view.lastLocation = { section: { current: index } }
      return { index }
    },
  }
  const controller = runInNewContext('new class { ' + methods + ' }', {
    postToHost(type, event) {
      assert.equal(type, 'ttsItemsReady')
      events.push(event)
    },
  })
  controller.mode = 'foliate'
  controller.foliateView = view
  controller.getActiveFoliateContents = () => view.renderer.getContents()
  controller.extractSectionSentencesWithCfi = (_, index) => [index]
  return async scope => {
    await controller.extractTtsItems(scope)
    assert.equal(events.length, 1)
    return events.pop()
  }
}

test('从第三章读到末章，优先采用 Foliate 的当前章节', async () => {
  const read = reader({ section: { current: 2 }, index: 0 })
  for (const page of [3, 4, 5]) {
    const event = await read(page === 3 ? 'currentPage' : 'nextSection')
    assert.equal(event.page, page)
    assert.equal(event.items[0], page - 1)
    assert.equal(event.hasNext, page < 5)
  }
  assert.equal((await read('nextSection')).items.length, 0)
  assert.equal((await reader({ index: 2 })('nextSection')).page, 4)
})

test('跳转失败或画布滞后时停止，避免重复朗读旧章节', async () => {
  for (const go of [() => undefined, () => { throw Error() }, index => ({ index })]) {
    const event = await reader({ section: { current: 2 } }, go)('nextSection')
    assert.equal(event.items.length, 0)
    assert.equal(event.hasNext, false)
  }
  assert.equal((await reader(null)('nextSection')).items.length, 0)
})
