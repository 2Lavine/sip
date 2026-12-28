/**
 * [INPUT]: shelfHost 提供当前平台的书目、封面、配色和打开动作。
 * [OUTPUT]: ShelfBar、ShelfDesk 和 ShelfUndo 提供书单目录、想读、选书和关联。
 * [POS]: 只在用户进入整理界面时挂载列表。日常浏览保留原生书架。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, List, View, Text, Scroll, signal, windowSize, type ListRef } from 'nsh'
import { Input } from 'nsh/base'
import {
  desk as d,
  colors as c,
  word as w,
  Jacket,
  openVolume,
  confirmLocal,
  lookup,
  original,
  favoriteBook,
  external,
  compact,
} from './shelfHost'
import { norm, baseTitle, type Volume } from './shelfPlan'

function Tap(p: { id: string; text: string; hit: () => void; active?: boolean; off?: boolean }) {
  return (
    <View
      testID={'plan-' + p.id}
      role="button"
      accessibilityLabel={p.text}
      accessibilityState={{ disabled: !!p.off, selected: !!p.active }}
      class="justify-center items-center active:opacity-60"
      style={{ minHeight: compact ? 35 : 44, minWidth: compact ? 36 : 44, paddingHorizontal: 9, opacity: p.off ? 0.45 : 1 }}
      onPress={() => {
        if (!p.off && !d.busy()) p.hit()
      }}
    >
      <Text style={{ color: p.active ? c().accent : c().ink, fontWeight: p.active ? 650 : 500, fontSize: compact ? 14 : 15 }}>
        {p.text}
      </Text>
    </View>
  )
}
export function ShelfBar() {
  return (
    <View class="flex-row items-center flex-wrap">
      <Tap id="home" text={w('home')} active={d.mode() === 'home'} hit={() => d.show('home')} />
      <Tap
        id="want"
        text={w('want') + (d.wanted().length ? ' ' + d.unique(d.wanted()).length : '')}
        active={d.mode() === 'want'}
        hit={() => d.show('want')}
      />
      <Tap
        id="lists"
        text={w('lists') + (d.lists().length ? ' ' + d.lists().length : '')}
        active={d.mode() === 'lists' || d.mode() === 'members'}
        hit={() => d.show('lists')}
      />
      {!compact && d.all().some((b) => b.wx) ? (
        <Tap id="wx" text={w('wx')} active={d.mode() === 'wx'} hit={() => d.show('wx')} />
      ) : null}
      <View class="flex-1" />
      <Tap id="pick" text={w('pick')} active={d.mode() === 'pick'} hit={() => d.pick()} />
    </View>
  )
}
export function ShelfUndo() {
  const count = computed(() => Object.entries(d.undo()?.undo || {}).filter(([k, old]) => k.startsWith('in:') && !old).length)
  return (
    <View>
      {d.error() ? <Text style={{ color: c().accent, fontSize: 14 }}>{d.error()}</Text> : null}
      {d.undo() ? (
        <View class="flex-row items-center justify-center" style={{ backgroundColor: c().wash, borderRadius: 10 }}>
          <Text style={{ color: c().ink, fontSize: 14 }}>
            {w('saved')}
            {count() ? '  +' + count() : ''}
          </Text>
          <Tap id="undo" text={w('undo')} active hit={() => void d.restore()} />
        </View>
      ) : null}
    </View>
  )
}
function Card(p: { id: string }) {
  const books = computed(() => d.members(p.id))
  return (
    <View
      testID={'plan-list-' + p.id}
      role="button"
      accessibilityLabel={d.v()['list:' + p.id]}
      onPress={() => {
        if (d.mode() === 'assign') {
          d.choices.set(d.choices().includes(p.id) ? d.choices().filter((i) => i !== p.id) : [...d.choices(), p.id])
        } else {
          d.target.set(p.id)
          d.show('members')
        }
      }}
      class="flex-row items-center active:opacity-60"
      style={{ gap: 12, minHeight: 98 }}
    >
      <View style={{ width: 76, height: 76 }}>
        {books().length ? (
          books()
            .slice(0, 3)
            .reverse()
            .map((b, i) => (
              <View
                class="absolute"
                style={{ left: (Math.min(3, books().length) - 1 - i) * 11, top: (Math.min(3, books().length) - 1 - i) * 3 }}
              >
                <Jacket b={b} size={48} />
              </View>
            ))
        ) : (
          <View style={{ width: 48, height: 68, borderRadius: 4, backgroundColor: c().wash }} />
        )}
      </View>
      <View class="flex-1" style={{ gap: 6 }}>
        <Text style={{ fontSize: 16, fontWeight: 600, color: c().ink, numberOfLines: 2 }}>{d.v()['list:' + p.id]}</Text>
        <Text style={{ fontSize: 14, color: c().sub }}>{books().length}</Text>
      </View>
      <Text style={{ fontSize: 18, color: c().accent }}>
        {d.mode() === 'assign' ? (d.choices().includes(p.id) ? '✓' : '○') : '›'}
      </Text>
    </View>
  )
}
function BookLine(p: { b: Volume; outside: boolean }) {
  const picking = () => d.mode() === 'pick' || d.mode() === 'add'
  function hit() {
    if (picking()) {
      if (!d.locked(p.b)) d.toggle([p.b.key])
      return
    }
    if (d.mode() === 'local') {
      if (!checking()) candidate.set(p.b.key)
      return
    }
    if (p.b.wx && !d.linked(p.b)) d.select(p.b)
    else openVolume(d.linked(p.b) || p.b)
  }
  return (
    <View class="flex-row items-center" style={{ minHeight: 72, borderBottomWidth: 0.5, borderColor: c().line }}>
      <View
        class="flex-1 flex-row items-center active:opacity-60"
        role="button"
        accessibilityLabel={p.b.title}
        accessibilityState={{ selected: d.picked().has(p.b.key), disabled: d.locked(p.b) }}
        style={{ gap: 12, minHeight: 68, opacity: d.locked(p.b) ? 0.58 : 1 }}
        testID={'plan-volume-' + p.b.id}
        onPress={hit}
        onLongPress={() => {
          if (!picking() && d.mode() !== 'local') d.select(p.b)
        }}
      >
        {picking() ? (
          <Text style={{ fontSize: 17, color: c().accent }}>{d.locked(p.b) ? '–' : d.picked().has(p.b.key) ? '✓' : '○'}</Text>
        ) : (
          <Jacket b={p.b} size={36} />
        )}
        <View class="flex-1" style={{ gap: 5 }}>
          <Text style={{ fontSize: 16, fontWeight: 550, color: c().ink, numberOfLines: 2 }}>{p.b.title}</Text>
          <Text style={{ fontSize: 13, color: c().sub, numberOfLines: 2 }}>
            {[p.b.author, p.b.info, d.locked(p.b) ? w('added') : '', d.linked(p.b) ? w('linked') : '']
              .filter(Boolean)
              .join('  ·  ')}
          </Text>
        </View>
      </View>
      {!p.outside && d.mode() === 'want' ? (
        <View class="flex-row">
          <Tap id={'up-' + p.b.key} text="↑" hit={() => void d.move(p.b.key, -1)} />
          <Tap id={'down-' + p.b.key} text="↓" hit={() => void d.move(p.b.key, 1)} />
          <Tap id={'skip-' + p.b.key} text={w('out')} hit={() => void d.queue([p.b.key], true)} />
        </View>
      ) : null}
      {!p.outside && d.mode() === 'members' ? (
        <Tap id={'out-' + p.b.key} text={w('out')} hit={() => void d.remove(d.target(), p.b.key)} />
      ) : null}
      {!picking() && d.mode() !== 'local' ? <Tap id={'more-' + p.b.key} text="···" hit={() => d.select(p.b)} /> : null}
    </View>
  )
}
const candidate = signal('')
const checking = signal(false)
async function confirm(b: Volume) {
  if (checking()) return
  checking.set(true)
  try {
    if ((await confirmLocal(d.focus(), b)) && d.mode() === 'local') d.show('action')
  } finally {
    checking.set(false)
  }
}
function Detail(p: { b: Volume }) {
  const key = () => p.b.key,
    linked = () => d.linked(p.b)
  const possible = computed(() => d.all().filter((x) => !x.wx && baseTitle(x.title) === baseTitle(p.b.title)))
  const other = computed(() => d.all().find((b) => b.wx && d.linked(b)?.key === key()))
  const queued = () => !!d.v()['want:' + key()]
  return (
    <Scroll class="flex-1" scrollbar={false}>
      <View style={{ gap: 12, paddingTop: 14, paddingBottom: 56 }}>
        <View class="flex-row items-center" style={{ gap: 16 }}>
          <Jacket b={p.b} size={72} />
          <View class="flex-1" style={{ gap: 7 }}>
            <Text style={{ fontSize: 21, fontWeight: 650, color: c().ink }}>{p.b.title}</Text>
            <Text style={{ fontSize: 14, color: c().sub }}>{[p.b.author, p.b.info].filter(Boolean).join(' · ')}</Text>
          </View>
        </View>
        {p.b.wx ? (
          <View style={{ gap: 8 }}>
            {linked() ? (
              <View>
                <Text style={{ fontSize: 15, color: c().ink }}>
                  {w('linked')} · {linked()!.title} · {linked()!.info}
                </Text>
                <Tap
                  id="read-local"
                  active
                  text={linked()!.cloud ? w('download') : w('edition')}
                  hit={() => openVolume(linked()!)}
                />
                <Tap id="unlink" text={w('unlink')} hit={() => void d.bind(key(), '')} />
              </View>
            ) : possible().length ? (
              <Text style={{ color: c().sub, fontSize: 14 }}>
                {w('candidate')} · {possible().length}
              </Text>
            ) : null}
            <View class="flex-row flex-wrap">
              <Tap
                id="local"
                text={w('book')}
                active={possible().length > 0}
                hit={() => {
                  candidate.set('')
                  d.show('local')
                }}
              />
              <Tap id="lookup" text={w('lookup')} active hit={() => lookup(p.b)} />
              <Tap id="notes" text={w('notes')} hit={() => original(p.b)} />
              {external(p.b) ? <Tap id="external" text={w('go')} hit={() => external(p.b)?.()} /> : null}
            </View>
            <Text style={{ fontSize: 13, color: c().sub }}>{w('personal')}</Text>
          </View>
        ) : (
          <View class="flex-row flex-wrap">
            <Tap id="read" active text={p.b.cloud ? w('download') : w('read')} hit={() => openVolume(p.b)} />
            {other() ? <Tap id="related" text={w('wx')} hit={() => d.select(other()!)} /> : null}
            <Tap
              id="hide"
              text={d.v()['hide:' + key()] ? w('show') : w('hide')}
              hit={() => void d.save({ ['hide:' + key()]: d.v()['hide:' + key()] ? '' : '1' })}
            />
          </View>
        )}
        <View class="flex-row flex-wrap">
          <Tap id="queue" active text={queued() ? w('skip') : w('next')} hit={() => void d.queue([key()], queued())} />
          <Tap id="assign" active text={w('assign')} hit={() => d.assign([key()])} />
          {favoriteBook(p.b) ? <Tap id="favorite" text={favoriteBook(p.b)!.label} hit={() => favoriteBook(p.b)!.hit()} /> : null}
        </View>
        {d
          .lists()
          .filter((id) => d.group().counts.get(id)?.has(key()))
          .map((id) => (
            <Card id={id} />
          ))}
      </View>
    </Scroll>
  )
}
const anchors = new Map<string, string>()
export function ShelfDesk() {
  const mode = d.mode
  const picking = () => mode() === 'pick' || mode() === 'add'
  const listing = () => mode() === 'lists' || mode() === 'assign'
  const name = () => d.v()['list:' + d.target()] || ''
  const selected = () => d.selected().length
  const chosen = () => d.index().get(candidate())
  const facet = signal<'author' | 'batch' | ''>('')
  const browsing = () => mode() === 'authors' && !d.author()
  const grouping = () => (browsing() ? 'author' : picking() ? facet() : '')
  const bucket = (b: Volume) => b.author || w('unknown')
  const facets = computed(() => {
    const counts = new Map<string, number>()
    if (grouping())
      for (const b of d.all()) {
        if (browsing() && b.wx) continue
        const key = grouping() === 'author' ? bucket(b) : d.day(b)
        if (key) counts.set(key, (counts.get(key) || 0) + 1)
      }
    return Array.from(counts.keys())
      .sort((a, b) => (grouping() === 'author' ? counts.get(b)! - counts.get(a)! : b.localeCompare(a)))
      .filter((s) => norm(s).includes(norm(d.query())))
  })
  const eligible = computed(() => d.available().map((b) => b.key))
  const allOn = () => eligible().length > 0 && eligible().every((k) => d.picked().has(k))
  const ids = computed(() => d.lists().filter((id) => norm(d.v()['list:' + id]).includes(norm(d.query()))))
  const columns = () => (windowSize().width >= 1100 ? 3 : windowSize().width >= 710 ? 2 : 1)
  const cards = computed(() =>
    ids()
      .filter((_, i) => i % columns() === 0)
      .map((_, i) => ids().slice(i * columns(), i * columns() + columns())),
  )
  const side = () =>
    mode() === 'members' && windowSize().width >= 960 && windowSize().width > windowSize().height && d.lists().length > 1
  const rows = computed(() => [...d.results(), ...d.outside()])
  const scope = () => [mode(), d.target(), d.author(), d.batch(), d.free()].join(':')
  let stack: ListRef | undefined
  function position() {
    const k = scope()
    const anchor = d.query() ? '' : anchors.get(k)
    setTimeout(() => {
      if (k !== scope() || !stack) return
      const i = anchor ? rows().findIndex((b) => b.key === anchor) : 0
      if (rows().length) stack.scrollToIndex({ index: Math.max(i, 0), animated: false, viewPosition: 0 })
    }, 0)
  }
  function back() {
    if (mode() === 'action') {
      d.closeDetail()
      return
    }
    if (mode() === 'authors') {
      if (d.author()) d.show('authors')
      else d.show('lists')
      return
    }
    if (facet()) {
      facet.set('')
      d.query.set('')
      return
    }
    if (mode() === 'local') {
      d.show('action')
      return
    }
    if (mode() === 'add' || mode() === 'delete') {
      d.show('members')
      return
    }
    if (mode() === 'name' && selected()) {
      d.show('assign')
      return
    }
    d.show(mode() === 'members' || mode() === 'name' ? 'lists' : 'home')
  }
  function create() {
    if (mode() !== 'assign') d.selected.set([])
    d.newName()
  }
  function narrow(by: 'author' | 'batch') {
    d.query.set('')
    const chosen = by === 'author' ? d.author : d.batch
    if (chosen()) chosen.set('')
    else facet.set(by)
  }
  return (
    <View
      testID="plan-desk"
      class="flex-1"
      style={{ paddingHorizontal: compact ? 24 : 16, backgroundColor: c().paper, paddingBottom: compact ? 8 : 16 }}
    >
      <View class="flex-row items-center flex-wrap">
        <Tap id="back" text={'‹ ' + w('back')} hit={back} />
        <Text style={{ flex: 1, color: c().ink, fontSize: 17, fontWeight: 650, numberOfLines: 1 }}>
          {mode() === 'members' ? name() : mode() === 'add' ? w('add') + ' · ' + name() : w(mode())}
        </Text>
        {listing() ? <Tap id="new" text={'＋ ' + w('new')} active hit={create} /> : null}
        {mode() === 'members' ? <Tap id="add" text={'＋ ' + w('add')} active hit={() => d.pick(d.target())} /> : null}
        {mode() === 'want' ? <Tap id="choose" text={w('pick')} hit={() => d.pick()} /> : null}
      </View>
      <View class="flex-row flex-1">
        {side() ? (
          <List
            scrollbar={false}
            class="h-full"
            style={{ width: 196, marginRight: 16 }}
            each={d.lists()}
            estimatedItemSize={48}
            keyExtractor={(id) => id}
          >
            {(id) => (
              <Tap
                id={'switch-' + id()}
                text={d.v()['list:' + id()]}
                active={id() === d.target()}
                hit={() => {
                  d.target.set(id())
                  d.query.set('')
                  position()
                }}
              />
            )}
          </List>
        ) : null}
        {mode() === 'action' ? (
          d.current() ? (
            <Detail b={d.current()!} />
          ) : null
        ) : mode() === 'delete' ? (
          <View style={{ gap: 12 }}>
            <Text style={{ color: c().ink, fontSize: 16 }}>
              {name()} · {w('keep')}
            </Text>
            <Tap
              id="confirm-delete"
              active
              text={w('delete')}
              hit={() =>
                void d.save({ ['list:' + d.target()]: '' }).then((ok) => {
                  if (ok) d.show('lists')
                })
              }
            />
          </View>
        ) : mode() === 'name' ? (
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <Input
              class="flex-1"
              testID="plan-title"
              autoFocus
              value={d.draft()}
              onChange={(e) => d.draft.set(e.value)}
              placeholder={w('name')}
              style={{
                height: 44,
                fontSize: 16,
                color: c().ink,
                backgroundColor: c().wash,
                borderRadius: 10,
                paddingHorizontal: 12,
              }}
            />
            <Tap id="save" text={w('done')} active off={!d.draft().trim() || d.draft().length > 100} hit={() => void d.name()} />
          </View>
        ) : (
          <View class="flex-1" style={{ gap: 6 }}>
            {mode() === 'members' ? (
              <View class="flex-row">
                <Tap
                  id="rename"
                  text={w('rename')}
                  hit={() => {
                    d.selected.set([])
                    d.newName(d.target())
                  }}
                />
                <Tap id="delete" text={w('delete')} hit={() => d.show('delete')} />
              </View>
            ) : null}
            {mode() === 'lists' ? (
              <View class="flex-row">
                <Tap id="authors" text={w('authors')} hit={() => d.show('authors')} />
                <Tap
                  id="unfiled"
                  text={w('free')}
                  hit={() => {
                    d.pick()
                    d.free.set(true)
                  }}
                />
              </View>
            ) : null}
            {mode() === 'authors' && d.author() ? (
              <Tap id="by-author" text={d.author()} active hit={() => d.show('authors')} />
            ) : null}
            <Input
              testID="plan-filter"
              value={d.query()}
              placeholder={listing() ? w('name') : grouping() ? w('search') : w('filter')}
              onChange={(e) => {
                d.query.set(e.value)
                position()
              }}
              style={{
                height: 40,
                fontSize: 15,
                color: c().ink,
                backgroundColor: c().wash,
                borderRadius: 10,
                paddingHorizontal: 12,
              }}
            />
            {picking() && !facet() ? (
              <View class="flex-row items-center flex-wrap">
                <Tap id="author" active={!!d.author()} text={d.author() || w('authors')} hit={() => narrow('author')} />
                <Tap
                  id="batch"
                  active={!!d.batch()}
                  text={d.batch() === 'latest' ? w('addedBatch') : d.batch() || w('batch')}
                  hit={() => narrow('batch')}
                />
                <Tap id="free" active={d.free()} text={w('free')} hit={() => d.free.set(!d.free())} />
                <Tap
                  id="all"
                  active
                  text={(allOn() ? w('clear') : w('all')) + ' ' + eligible().length}
                  hit={() => d.toggle(eligible())}
                />
              </View>
            ) : null}
            {facet() === 'batch' && d.newestBatch() ? (
              <Tap
                id="latest"
                text={w('addedBatch')}
                hit={() => {
                  d.batch.set('latest')
                  facet.set('')
                }}
              />
            ) : null}
            {grouping() ? (
              <List class="flex-1" scrollbar={false} each={facets()} estimatedItemSize={46} keyExtractor={(s) => s}>
                {(s) => (
                  <Tap
                    id={'facet-' + s()}
                    text={s()}
                    hit={() => {
                      ;(grouping() === 'author' ? d.author : d.batch).set(s())
                      facet.set('')
                      d.query.set('')
                    }}
                  />
                )}
              </List>
            ) : listing() ? (
              <List class="flex-1" scrollbar={false} each={cards()} estimatedItemSize={100} keyExtractor={(row) => row.join(':')}>
                {(row) => (
                  <View class="flex-row" style={{ gap: 12 }}>
                    {row().map((id) => (
                      <View style={{ width: (Math.floor(94 / columns()) + '%') as `${number}%` }}>
                        <Card id={id} />
                      </View>
                    ))}
                  </View>
                )}
              </List>
            ) : (
              <List
                class="flex-1"
                scrollbar={false}
                testID="plan-results"
                each={rows()}
                ref={(r) => {
                  stack = r
                  position()
                }}
                onViewableItemsChange={(e) => {
                  const first = e.viewableItems[0]
                  if (first && !d.query() && rows()[first.index]) anchors.set(scope(), rows()[first.index].key)
                }}
                estimatedItemSize={72}
                keyExtractor={(b) => b.key}
              >
                {(b, i) => (
                  <View>
                    {i() === d.results().length ? (
                      <Text style={{ color: c().sub, fontSize: 14, paddingVertical: 10 }}>
                        {w('other')} · {d.outside().length}
                      </Text>
                    ) : null}
                    <BookLine b={b()} outside={i() >= d.results().length} />
                  </View>
                )}
              </List>
            )}
            {!(listing() ? ids() : grouping() ? facets() : rows()).length ? (
              <Text style={{ fontSize: 15, color: c().sub }}>
                {d.query() || picking() || mode() === 'local' ? w('empty') : w('start')}
              </Text>
            ) : null}
            {mode() === 'local' && chosen() ? (
              <View>
                <Text style={{ color: c().ink, fontSize: 14 }}>
                  {chosen()!.title} · {chosen()!.author} · {chosen()!.info}
                </Text>
                <Tap
                  id="bind"
                  off={checking()}
                  text={chosen()!.cloud ? w('confirm') : w('link')}
                  active
                  hit={() => void confirm(chosen()!)}
                />
              </View>
            ) : null}
            {picking() && !facet() ? (
              <View class="flex-row items-center flex-wrap">
                <Text style={{ color: c().ink, fontSize: 15 }}>{selected()}</Text>
                {mode() === 'pick' ? (
                  <Tap
                    id="want-add"
                    off={!selected()}
                    text={w('next')}
                    hit={() =>
                      void d.queue(d.selected()).then((ok) => {
                        if (ok) d.show('want')
                      })
                    }
                  />
                ) : null}
                <Tap
                  id="apply"
                  active
                  off={!selected()}
                  text={mode() === 'add' ? w('add') + ' ' + selected() : w('assign')}
                  hit={() => (mode() === 'add' ? void d.add([d.target()], d.selected()) : d.assign(d.selected()))}
                />
              </View>
            ) : mode() === 'assign' ? (
              <Tap
                id="apply"
                active
                off={!d.choices().length}
                text={w('done') + ' · ' + selected() + ' × ' + d.choices().length}
                hit={() => void d.add(d.choices(), d.selected())}
              />
            ) : null}
          </View>
        )}
      </View>
      <ShelfUndo />
    </View>
  )
}
