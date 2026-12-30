import type { ScoreRule, ScoreTier } from '../events.ts'

export const TIER_PERCENT: Record<ScoreTier, number> = { gold: 100, green: 80, yellow: 50, red: 0 }

export const FEET = 0.3048
const MPH = 0.44704

/** Oregon Revised Statutes behind each rule, checked against the published text. */
export const RULES: Record<ScoreRule, { name: string; citation: string }> = {
  // Signal continuously for at least the last 100 feet before turning.
  turnSignal: { name: 'Turn signal', citation: 'ORS 811.335(1)(b)' },
  // The same 100 feet, for changing lanes.
  laneChange: { name: 'Lane change signal', citation: 'ORS 811.375(1)(b)' },
  // Stop at the stop line, then yield.
  stopSign: { name: 'Stop sign', citation: 'ORS 811.260(15)' },
  // Stop at the line and wait for green, except for turns that ORS 811.360 allows after stopping.
  redLight: { name: 'Red light', citation: 'ORS 811.260(7)-(8), 811.360' },
  // Yield signs at the entry; an appropriate signal at the exit.
  roundabout: { name: 'Roundabout', citation: 'ORS 811.260(16), 811.400(1)(b)' },
  flashingYellow: { name: 'Flashing yellow arrow', citation: 'ORS 811.260(13)' },
  // Finish a left turn in the lane it was begun in, and stay within that lane on the way through.
  turnLane: { name: 'Dual left-turn lanes', citation: 'ORS 811.340(1), 811.370' },
  // Yield to riders in a bicycle lane, including when turning across it.
  bikeLane: { name: 'Bike lane', citation: 'ORS 811.050' },
  // Stop, and stay stopped, for anyone crossing in your lane or the one beside it, painted crosswalk or not.
  crosswalk: { name: 'Pedestrian in crosswalk', citation: 'ORS 811.028' },
}

/** Clear space, in meters, between the middle of the car and the line beside its turning lane. Less than this and a wheel is on the line. */
export const TURN_LANE_CLEAR = 0.8

/** Tier for keeping to one lane of a dual left turn. `clear` is the least room there was, negative once across. */
export function gradeTurnLane(clear: number): ScoreTier {
  return clear >= TURN_LANE_CLEAR ? 'gold' : clear > 0 ? 'yellow' : 'red'
}

/** Below this the car counts as stopped. */
export const STOPPED = 0.1
export const GOLD_HOLD = 0.5
export const GREEN_HOLD = 0.15
export const BLOWN_SPEED = 5 * MPH
/** Meters before leaving a roundabout's pavement by which the exit signal should be on: about where the car starts to peel off. */
export const EXIT_LEAD = 10
/** Below this, there was not enough road since the last turn for the full 100 feet. */
export const FULL_ROOM_FEET = 90

/**
 * Tier for a signal that was on when the turn or lane change began.
 * `feet` is how far before it the signal came on. `room` is how much road there was to signal on.
 */
export function gradeSignal(feet: number, room = Infinity): ScoreTier {
  if (room < FULL_ROOM_FEET) return feet >= room * 0.8 ? 'gold' : feet >= room * 0.5 ? 'green' : 'yellow'
  if (feet >= 90 && feet <= 130) return 'gold'
  if (feet >= 50 && feet <= 200) return 'green'
  return 'yellow'
}

/** Tier for a required stop. `behindLine` is false when the car stopped a little past the line. */
export function gradeStop(holdSeconds: number, behindLine: boolean, slowest: number): ScoreTier {
  if (holdSeconds >= GOLD_HOLD && behindLine) return 'gold'
  if (holdSeconds >= GREEN_HOLD) return 'green'
  return slowest < BLOWN_SPEED ? 'yellow' : 'red'
}

/** Tier for leaving a roundabout. `lead` is meters between signaling and leaving, or null for no signal. */
export function gradeExit(lead: number | null): ScoreTier {
  if (lead === null) return 'yellow'
  return lead >= EXIT_LEAD ? 'gold' : 'green'
}
