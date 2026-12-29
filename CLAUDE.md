# Bend Driving Instructor Simulator

3D browser driving-instructor sim set in Bend, Oregon, following Oregon DMV law. Built for a learner driver.
Stack: TypeScript, Vite, Three.js. Hosted on GitHub Pages; offline PWA planned.
See [ARCHITECTURE.md](ARCHITECTURE.md) for data flow and the roadmap.

## CRITICAL WORKFLOW RULE
**Never write code immediately.** For every prompt:
1. Output a concise 5-to-7 bullet implementation plan listing the exact files to create or modify.
2. STOP and wait for the user to reply "Go".

## Commands
- `npm run dev`: local dev server
- `npm run build`: type-check and production build (must pass before work is called done)
- `npm test`: Vitest unit tests for physics and rules

## Non-negotiable rules

### 1. Strict modular separation
| Folder | Owns | Must never |
|---|---|---|
| `src/controls/` | `InputManager`: PC keyboard, mobile touch buttons, USB wheel/pedals (Gamepad API) | Contain vehicle dynamics |
| `src/physics/` | `VehiclePhysics` (weighted Sim-Lite SUV handling, 5-second rewind ring buffer), `VehicleConfig` data in `vehicles.ts` | Touch the DOM, add listeners, or import Three.js |
| `src/world/` | 3x3 chunk tile streamer (`public/tiles/`), Cascades horizon sky-ring, Smart Bubble traffic/pedestrians, vehicle visuals, cameras | Decide scoring or read input devices |
| `src/rules/` | 4-tier Oregon DMV scoring, Web Audio/TTS feedback | Render UI |
| `src/modes/` | Sketch-to-Spline Tutorial Planner (3/4 top-down), Guided GPS, Exam GPS, Free Drive, live rule-obeying Ghost Instructor | Duplicate physics or scoring |
| `src/ui/` | Event-driven 3-layer minimal HUD | Cover 15% or more of the screen, or block the center windshield (user-opened overlays that pause driving, such as the city map, are exempt) |

- Modules communicate through the typed bus in `src/events.ts`; `src/main.ts` does the wiring.
- Vehicles are data-driven. Add a car by adding a `VehicleConfig` in `src/physics/vehicles.ts`, never by branching in physics.
  The default is the 2008 Nordic CX90, a de-badged 2008 XC90 lookalike. Do not use real badges or logos.
- Only the active control mode may have listeners or DOM mounted. Touch controls fully unmount in PC and Wheel modes.
- Scoring tiers: Gold 100%, Green 80%, Yellow 50%, Red 0%. Base rules on the Oregon DMV manual or ORS, and cite the source in the rule definition.

### 2. Model and coordinate standards
- Units are meters. **+Z forward, Y up.** In this right-handed frame the car's **left is +X**, so the US driver sits at +X.
- Vehicle origin: centered on the footprint, at ground level.
- Vehicle `.glb` files live in `public/models/` (e.g. `/models/nordic_cx90.glb`) and use exactly these child mesh names:
  `Car_Body`, `Cockpit_Interior`, `Steering_Wheel`, `Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR`,
  `Signal_Left_F`, `Signal_Left_R`, `Signal_Right_F`, `Signal_Right_R`
- Optional dash meshes are children of `Cockpit_Interior`: `Dash_GPS_Screen` (GPS display surface) and `Dash_Mascot` (Easter egg; toggle with `visible`).
- Load public files via `import.meta.env.BASE_URL`; a hard-coded leading `/` breaks on GitHub Pages.

### 3. Browser and mobile performance
- Target 60 FPS on mobile: frustum culling on, repeated props instanced, no per-frame allocations in hot paths.
- All sound is synthesized with Web Audio. No external audio files.
