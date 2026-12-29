import type { NavApproach, NavControl } from './navTypes.ts'

/**
 * Traffic signal timing. A pure function of time, so lights, rules and rewinding always agree.
 * No Three.js here: the rules engine and tests use it too.
 */
export type Light = 'red' | 'yellow' | 'green'
/** What a left-turning driver faces. */
export type LeftLight = Light | 'flashing_yellow'

const GREEN = 18
const YELLOW = 4
/** Every direction is red between phases. */
const ALL_RED = 2
/** The protected left arrow that runs before the through green, where a street has left arrows. */
const LEAD_GREEN = 7
const LEAD_YELLOW = 3
const LEAD_RED = 1
const LEAD = LEAD_GREEN + LEAD_YELLOW + LEAD_RED

export interface SignalPlan {
  cycle: number
  offset: number
  /** Per approach: when its street's turn starts, how long the left-arrow lead is, and its left signal. */
  approaches: { start: number; lead: number; left: 'circular' | 'flashing_yellow_arrow' | 'green_arrow' }[]
}

const arrow = (a: NavApproach) => a.leftTurn?.signal === 'flashing_yellow_arrow' || a.leftTurn?.signal === 'green_arrow'

/** Approaches along the same street run together; the cross street takes the other half of the cycle. */
export function planSignals(control: NavControl): SignalPlan {
  const main = control.approaches[0].heading
  const street = control.approaches.map((a) => (Math.abs(Math.cos(a.heading - main)) > Math.SQRT1_2 ? 0 : 1))
  const lead = [0, 1].map((n) => (control.approaches.some((a, i) => street[i] === n && arrow(a)) ? LEAD : 0))
  const length = lead.map((seconds) => seconds + GREEN + YELLOW + ALL_RED)
  const cycle = length[0] + length[1]
  let hash = 0
  for (const c of control.id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return {
    cycle,
    offset: hash % cycle,
    approaches: control.approaches.map((a, i) => ({
      start: street[i] * length[0],
      lead: lead[street[i]],
      left: arrow(a) ? (a.leftTurn!.signal as 'flashing_yellow_arrow' | 'green_arrow') : 'circular',
    })),
  }
}

const since = (plan: SignalPlan, i: number, time: number) => {
  const t = (time + plan.offset - plan.approaches[i].start) % plan.cycle
  return t < 0 ? t + plan.cycle : t
}

/** The circular light for one approach. */
export function throughLight(plan: SignalPlan, i: number, time: number): Light {
  const t = since(plan, i, time) - plan.approaches[i].lead
  if (t < 0 || t >= GREEN + YELLOW) return 'red'
  return t < GREEN ? 'green' : 'yellow'
}

/** The light that governs a left turn: an arrow if there is one, otherwise the circular light. */
export function leftLight(plan: SignalPlan, i: number, time: number): LeftLight {
  const { left, lead } = plan.approaches[i]
  if (left === 'circular') return throughLight(plan, i, time)
  const t = since(plan, i, time)
  if (t < LEAD_GREEN) return 'green'
  if (t < LEAD_GREEN + LEAD_YELLOW) return 'yellow'
  if (left === 'green_arrow' || t < lead) return 'red'
  const through = throughLight(plan, i, time)
  return through === 'green' ? 'flashing_yellow' : through
}
