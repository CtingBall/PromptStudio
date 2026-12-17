import test from 'node:test'
import assert from 'node:assert/strict'
import { duplicateIds, matchesSmart, moveError, normalizedPath, useSelection } from '../src/lib/explorer.ts'
import type { PromptSet } from '../src/lib/types.ts'

function group(id: string, terms: string[] = [], negative = ''): PromptSet {
  return { id, name: id, createdAt: 0, updatedAt: 0, negative,
    tags: terms.map(en => ({ id: en, en, zh: '', weight: 1 })) }
}

test('duplicate filter includes the first match, skips drafts and respects weights and negatives', () => {
  const a = group('a', ['Rain', 'night'], 'sun, dust')
  const b = group('b', [' night ', 'rain'], 'Dust，sun')
  const c = group('c', ['Rain', 'night'], 'sun, dust')
  c.tags[0].weight = 1.2
  const ids = duplicateIds([a, b, c, group('d', ['Rain', 'night']), group('e'), group('f')])
  assert.deepEqual(ids, new Set(['a', 'b']))
  assert.ok(matchesSmart(a, 'duplicates', ids))
  assert.ok(!matchesSmart(c, 'duplicates', ids))
})

test('smart filters distinguish folders, labels and shots independently', () => {
  const s = group('s')
  s.labels = [' ']
  assert.ok(matchesSmart(s, 'loose') && matchesSmart(s, 'unlabeled') && matchesSmart(s, 'noShots'))
  s.folder = 'A/B'
  assert.ok(!matchesSmart(s, 'loose') && matchesSmart(s, 'unlabeled'))
  s.labels.push('夜景')
  s.shots = [{ id: 'img', at: 1 }]
  assert.ok(!matchesSmart(s, 'unlabeled') && matchesSmart(s, 'shots'))
})

test('archive validates the entire move before changing any folder', () => {
  assert.equal(normalizedPath('/ A / /B/ '), 'A/B')
  assert.equal(normalizedPath(' / '), '')
  assert.ok(moveError(['A'], 'A/B', []))
  assert.ok(moveError(['A'], 'A', []))
  assert.ok(moveError(['A', 'B'], 'C', ['C/B']))
  assert.ok(moveError(['A/D', 'B/D'], '', []))
  assert.equal(moveError(['A'], 'AB', ['A']), '')
  assert.equal(moveError(['A'], '', ['A']), '')
})

test('checkbox toggles anchor shift ranges; pruning and clearing repair both cursors', () => {
  let keys = ['a', 'b', 'c', 'd']
  const s = useSelection(() => keys)
  s.toggle('b')
  s.click({ shiftKey: true, ctrlKey: false, metaKey: false }, 'd')
  assert.deepEqual(s.sel.value, ['b', 'c', 'd'])
  keys = ['a', 'c']
  s.prune()
  assert.deepEqual([s.anchor.value, s.focus.value], ['c', 'c'])
  s.clear()
  assert.deepEqual([s.anchor.value, s.focus.value], ['', ''])
  assert.equal(s.move(Infinity, false), 'c')
  s.toggle('c')
  assert.equal(s.move(-Infinity, false), 'a')
  s.all()
  assert.deepEqual([s.anchor.value, s.focus.value], ['a', 'c'])
})
