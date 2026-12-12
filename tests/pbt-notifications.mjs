import test from 'node:test'
import assert from 'node:assert/strict'
import { Notifications, clearObsoleteNotifications } from '../lib/notifications.js'

// dec9a00a, f94cacc8. Delivery, inbox admission and listener completion
// are distinct. A single admitted message cannot be offered twice.
test('all admission, retention and wake combinations admit each notice exactly once', () => {
  for (let bits = 0; bits < 32; bits++) {
    const wake = !!(bits & 1), retain = !!(bits & 2), before = !!(bits & 4), after = !!(bits & 8)
    let busy = !!(bits & 16), attempts = 0, deliveries = 0
    const inbox = { nextStep: [], nextTurn: [] }
    const send = (message, mode) => {
      assert.equal(mode, wake)
      attempts++
      if (before && attempts === 1) throw Error('before')
      inbox[wake ? 'nextStep' : 'nextTurn'].push(message)
      deliveries++
      if (after) throw Error('after')
    }
    const agent = { inbox, steer: message => send(message, true), inject: message => send(message, false) }
    const n = new Notifications(agent, () => true, () => busy), message = { id: 'm' }
    const put = () => n.put('key', message, { wake, retain })
    if (!busy && (before || after)) assert.throws(put, /before|after/)
    else put()
    if (busy) assert.equal(attempts, 0)
    busy = false
    for (let i = 0; i < 5; i++) {
      try { n.flush() } catch (error) { assert.match(error.message, /before|after/) }
    }
    assert.equal(deliveries, 1)
    assert.equal(attempts, 1 + Number(before))
    assert.equal(n.entries.size, Number(retain))
    n.forget(message)
    assert.equal(n.entries.size, 0)
    assert.equal(n.staged.size, 0)
    assert.equal(n.byMessage.size, 0)
  }
})

test('a failed withdrawal keeps only unconfirmed owners, then drains without repeating successful removals', () => {
  for (let fail = 0; fail < 8; fail++) {
    const attempts = Array(8).fill(0)
    const inbox = { remove(id) { if (++attempts[id] === 1 && fail === id) throw Error('unconfirmed') } }
    const n = new Notifications({ inbox, steer() {} }, () => true, () => false)
    for (let i = 0; i < 8; i++) n.put('k' + i, { id: i })
    assert.throws(() => n.clear(), AggregateError)
    assert.deepEqual([...n.entries.keys()], ['k' + fail])
    n.clear(); n.clear()
    assert.deepEqual(attempts, attempts.map((_, index) => index === fail ? 2 : 1))
    assert.equal(n.byMessage.size, 0)
  }
})

test('reusing a delivery key while admission callbacks run never retires a replacement', () => {
  for (const mode of ['steer', 'inject']) {
    let queue
    const seen = []
    const agent = { inbox: { remove() {}, nextStep: [], nextTurn: [] }, [mode](message) {
      seen.push(message.id)
      if (message.id === 'old') {
        queue.forget(message)
        queue.put('same', { id: 'new' }, { wake: mode === 'steer' })
      }
    } }
    queue = new Notifications(agent, () => true, () => false)
    queue.put('same', { id: 'old' }, { wake: mode === 'steer', retain: false })
    queue.forget({ id: 'old' }); queue.flush()
    assert.deepEqual(seen, ['old', 'new'])
    assert.equal(queue.entries.get('same').message.id, 'new')
    queue.clear()
    assert.equal(queue.byMessage.size, 0)
  }
})

// 27d1ced9, f94cacc8. The native source and unchanged text are both
// required. Edited messages, attachments, goals and unknown rows stay put.
test('cold cleanup only retracts a matching, unedited, text-only process notice', () => {
  for (const kind of [undefined, 'unharnessed-notice', 'unharnessed-gates', 'user']) for (let flags = 0; flags < 16; flags++) {
    const message = { id: 'one', source: kind ? { kind } : undefined,
      content: [{ type: 'text', text: flags & 1 ? '[bash-done pid:42 exit:0] old' : '[Python kernel stopped] old' }] }
    if (flags & 2) message.content.push({ type: 'image', attachment: { id: 'test' } })
    const log = [{ type: 'agent/inbox/spliced', data: { inserted: [structuredClone(message)] } }]
    if (flags & 4) message.content[0].text += ' edited'
    const removed = [], inbox = { nextStep: [], nextTurn: [], remove: id => removed.push(id) }
    inbox[flags & 8 ? 'nextTurn' : 'nextStep'].push(message)
    clearObsoleteNotifications({ inbox, session: { snapshotEvents: () => log } })
    assert.deepEqual(removed, kind === 'unharnessed-notice' && !(flags & 6) ? ['one'] : [])
  }
})
