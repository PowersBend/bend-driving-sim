import type { EventBus, FeedbackSettings, ScoreTier } from '../events.ts'

/** A new key, so a "voice on" saved while that was the default does not carry over. */
const SETTINGS_KEY = 'bend-sim.feedback.v2'
const OLD_SETTINGS_KEY = 'bend-sim.feedback'
const VOICE_VOLUME = 0.45
/** Names that devices give their better voices, best first. */
const NATURAL_VOICES = [/natural|neural/i, /premium|enhanced/i, /google us english|samantha/i]
/** Older tips are dropped rather than read out long after the moment. */
const MAX_WAITING = 2

/** Notes as [frequency in Hz, start in seconds]. Every chime is gentle; Red falls instead of buzzing. */
const CHIMES: Record<ScoreTier, { notes: [number, number][]; type: OscillatorType; length: number }> = {
  gold: { notes: [[659.3, 0], [830.6, 0.09], [987.8, 0.18], [1318.5, 0.27]], type: 'sine', length: 0.7 },
  green: { notes: [[587.3, 0], [880, 0.12]], type: 'sine', length: 0.5 },
  yellow: { notes: [[523.3, 0], [523.3, 0.18]], type: 'triangle', length: 0.3 },
  red: { notes: [[392, 0], [293.7, 0.2]], type: 'triangle', length: 0.5 },
}

/** The instructor's voice, score chimes and blinker relay. Everything is synthesized; there are no audio files. */
export class InstructorFeedback {
  private bus: EventBus
  private settings: FeedbackSettings
  private audio: AudioContext | null = null
  private output: GainNode | null = null
  private click: AudioBuffer | null = null
  private lit = false
  private waiting = 0

  constructor(bus: EventBus) {
    this.bus = bus
    const sound = load<Partial<FeedbackSettings>>(OLD_SETTINGS_KEY)?.sound ?? true
    this.settings = { sound, voice: false, ...load<Partial<FeedbackSettings>>(SETTINGS_KEY) }
    // Browsers fill the voice list in the background, so ask early.
    if ('speechSynthesis' in window) speechSynthesis.getVoices()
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
      if (phase === 'off' || phase === 'report') this.hush()
      quiet = phase === 'driving' && kind === 'exam'
    })
    bus.on('guide', (line) => this.say(line))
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
        this.say(`${card.title} ${card.timing}`)
      }
      course = phase
      if (card?.gold) perfect()
    })
    bus.on('score', ({ tier, message }) => {
      if (!quiet) {
        this.chime(tier)
        this.say(message)
      }
    })
    bus.on('scoresRewound', () => this.hush())
    bus.on('bumped', (speed) => this.thud(speed))
    bus.on('coach', (line) => this.say(line))
    bus.on('demoChanged', (active) => {
      if (!active) this.hush()
    })
    bus.on('feedbackToggled', (key) => {
      this.settings = { ...this.settings, [key]: !this.settings[key] }
      save(SETTINGS_KEY, this.settings)
      if (key === 'voice' && !this.settings.voice) this.hush()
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

  private say(text: string): void {
    if (!this.settings.voice || !('speechSynthesis' in window)) return
    if (this.waiting >= MAX_WAITING) this.hush()
    const line = new SpeechSynthesisUtterance(text)
    line.lang = 'en-US'
    const voice = naturalVoice()
    if (voice) line.voice = voice
    line.volume = VOICE_VOLUME
    this.waiting++
    line.onend = line.onerror = () => {
      this.waiting = Math.max(0, this.waiting - 1)
    }
    speechSynthesis.speak(line)
  }

  private hush(): void {
    this.waiting = 0
    if ('speechSynthesis' in window) speechSynthesis.cancel()
  }
}

/** The most natural English voice on this device, or null to leave the choice to the browser. */
function naturalVoice(): SpeechSynthesisVoice | null {
  const english = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'))
  // American voices first among equals.
  english.sort((a, b) => Number(b.lang === 'en-US') - Number(a.lang === 'en-US'))
  for (const pattern of NATURAL_VOICES) {
    const found = english.find((v) => pattern.test(v.name))
    if (found) return found
  }
  return null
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
