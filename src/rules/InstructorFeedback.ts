import type { EventBus, FeedbackSettings, ScoreTier } from '../events.ts'

const SETTINGS_KEY = 'bend-sim.feedback.v2'
const OLD_SETTINGS_KEY = 'bend-sim.feedback'

/** Notes as [frequency in Hz, start in seconds]. Every chime is gentle; Red falls instead of buzzing. */
const CHIMES: Record<ScoreTier, { notes: [number, number][]; type: OscillatorType; length: number }> = {
  gold: { notes: [[659.3, 0], [830.6, 0.09], [987.8, 0.18], [1318.5, 0.27]], type: 'sine', length: 0.7 },
  green: { notes: [[587.3, 0], [880, 0.12]], type: 'sine', length: 0.5 },
  yellow: { notes: [[523.3, 0], [523.3, 0.18]], type: 'triangle', length: 0.3 },
  red: { notes: [[392, 0], [293.7, 0.2]], type: 'triangle', length: 0.5 },
}

/** Score chimes, bumps and the blinker relay. Coaching is always written, never spoken. Everything is synthesized; there are no audio files. */
export class InstructorFeedback {
  private bus: EventBus
  private settings: FeedbackSettings
  private audio: AudioContext | null = null
  private output: GainNode | null = null
  private click: AudioBuffer | null = null
  private lit = false

  constructor(bus: EventBus) {
    this.bus = bus
    const sound = load<Partial<FeedbackSettings>>(OLD_SETTINGS_KEY)?.sound ?? true
    this.settings = { sound: load<Partial<FeedbackSettings>>(SETTINGS_KEY)?.sound ?? sound }
    // Browsers keep audio off until the driver touches the page.
    window.addEventListener('pointerdown', this.unlock)
    window.addEventListener('keydown', this.unlock)

    bus.on('telemetry', ({ signalLit }) => {
      if (signalLit !== this.lit) this.relay(signalLit)
      this.lit = signalLit
    })
    // An exam gives nothing away until the end.
    let quiet = false
    bus.on('examChanged', ({ phase, kind }) => {
      quiet = phase === 'driving' && kind === 'exam'
    })
    // The dashboard mascot takes a perfect lesson or a perfect report card, and is earned again each session.
    let mascot = false
    const perfect = () => {
      if (mascot) return
      mascot = true
      bus.emit('mascotUnlocked', undefined)
    }
    bus.on('reportReady', ({ tier, average, passed }) => {
      if (tier) this.chime(tier)
      if (passed && average === 100) perfect()
    })
    let course = ''
    bus.on('courseChanged', ({ phase, card }) => {
      if (phase === 'card' && card && course !== 'card') {
        this.chime(card.passed ? 'gold' : 'yellow')
      }
      course = phase
      if (card?.gold) perfect()
    })
    bus.on('score', ({ tier }) => {
      if (!quiet) this.chime(tier)
    })
    bus.on('bumped', (speed) => this.thud(speed))
    bus.on('feedbackToggled', (key) => {
      this.settings = { ...this.settings, [key]: !this.settings[key] }
      save(SETTINGS_KEY, this.settings)
      bus.emit('feedbackChanged', this.settings)
    })
  }

  /** Announces saved settings. Call once everything is listening. */
  start(): void {
    this.bus.emit('feedbackChanged', this.settings)
  }

  private unlock = (): void => {
    if (!this.audio) {
      this.audio = new AudioContext()
      this.output = this.audio.createGain()
      this.output.gain.value = 0.5
      this.output.connect(this.audio.destination)
      this.click = clickNoise(this.audio)
    }
    if (this.audio.state === 'suspended') this.audio.resume().catch(() => {})
  }

  /** The higher "click" as the lamp lights, then the lower "clack" as it goes out. */
  private relay(on: boolean): void {
    if (!this.ready()) return
    const { audio, output } = this
    const noise = audio!.createBufferSource()
    noise.buffer = this.click
    const body = audio!.createBiquadFilter()
    body.type = 'bandpass'
    body.frequency.value = on ? 2600 : 1700
    body.Q.value = 2.5
    const level = audio!.createGain()
    level.gain.value = on ? 0.9 : 0.7
    noise.connect(body).connect(level).connect(output!)
    noise.start()
  }

  /** A soft, low bump: a falling tone under a little muffled noise, louder for harder hits. */
  private thud(speed: number): void {
    if (!this.ready()) return
    const audio = this.audio!
    const now = audio.currentTime
    const level = audio.createGain()
    level.gain.setValueAtTime(Math.min(0.8, 0.25 + speed * 0.08), now)
    level.gain.exponentialRampToValueAtTime(0.001, now + 0.28)
    level.connect(this.output!)
    const tone = audio.createOscillator()
    tone.frequency.setValueAtTime(90, now)
    tone.frequency.exponentialRampToValueAtTime(38, now + 0.25)
    tone.connect(level)
    tone.start(now)
    tone.stop(now + 0.3)
    const noise = audio.createBufferSource()
    noise.buffer = this.click
    const muffle = audio.createBiquadFilter()
    muffle.type = 'lowpass'
    muffle.frequency.value = 320
    noise.connect(muffle).connect(level)
    noise.start(now)
  }

  private chime(tier: ScoreTier): void {
    if (!this.ready()) return
    const { notes, type, length } = CHIMES[tier]
    const now = this.audio!.currentTime
    for (const [frequency, delay] of notes) {
      const tone = this.audio!.createOscillator()
      tone.type = type
      tone.frequency.value = frequency
      const level = this.audio!.createGain()
      const start = now + delay
      level.gain.setValueAtTime(0, start)
      level.gain.linearRampToValueAtTime(0.22, start + 0.012)
      level.gain.exponentialRampToValueAtTime(0.001, start + length)
      tone.connect(level).connect(this.output!)
      tone.start(start)
      tone.stop(start + length)
    }
  }

  private ready(): boolean {
    return this.settings.sound && this.audio?.state === 'running'
  }

}

/** A few milliseconds of fading noise, reused for every click. */
function clickNoise(audio: AudioContext): AudioBuffer {
  const buffer = audio.createBuffer(1, Math.round(audio.sampleRate * 0.025), audio.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp((-7 * i) / data.length)
  return buffer
}

// Storage can be blocked, for example in private windows. Settings then last until the page closes.
function load<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Not saved; see above.
  }
}
