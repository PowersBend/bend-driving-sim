import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { EventBus, type EventMap } from '../../events.ts'
import { InstructorFeedback } from '../InstructorFeedback.ts'

describe('the dashboard mascot', () => {
  beforeAll(() => void vi.stubGlobal('window', { addEventListener: () => {} }))
  afterAll(() => void vi.unstubAllGlobals())

  function setup() {
    const bus = new EventBus()
    let unlocks = 0
    bus.on('mascotUnlocked', () => unlocks++)
    new InstructorFeedback(bus).start()
    const card = (gold: boolean) => bus.emit('courseChanged', { phase: 'card', card: { passed: true, gold, title: '', timing: '' } } as EventMap['courseChanged'])
    const report = (average: number, passed = true) => bus.emit('reportReady', { tier: 'gold', average, passed } as EventMap['reportReady'])
    return { bus, card, report, unlocks: () => unlocks }
  }

  it('stays hidden at startup, for a Gold in Free Drive and for anything short of perfect', () => {
    const { bus, card, report, unlocks } = setup()
    bus.emit('score', { tier: 'gold', message: '' } as EventMap['score'])
    card(false)
    report(96)
    report(100, false)
    expect(unlocks()).toBe(0)
  })

  it('is earned once, by a perfect lesson or a perfect report card', () => {
    const lesson = setup()
    lesson.card(true)
    lesson.card(true)
    expect(lesson.unlocks()).toBe(1)
    const exam = setup()
    exam.report(100)
    expect(exam.unlocks()).toBe(1)
  })
})
