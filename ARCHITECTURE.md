# Architecture

## Data flow
```
controls/InputManager --DriveInput--> physics/VehiclePhysics --VehicleState--> world/ (rig, cameras)
        |                                      |
        +---- action events ----+              +--telemetry event--> ui/ (later: rules/, modes/)
                                v
                     events.ts <--> main.ts (wiring)
```
- Physics runs at a fixed 120 Hz. Rendering interpolates between the last two states, so handling does not depend on frame rate.
- `DriveInput` is the same for every device: steer (-1 left to +1 right), throttle and brake (0 to 1), and whether steering is analog.
- `LookInput` (look keys, pointer drag, gamepad stick) goes from `InputManager` to `CameraRig` through `main.ts`. `LookControls` runs beside whichever source is active and is disposed with it.
- One-shot commands (signals, rewind, camera, gear, HUD) travel as `action` events, so keys, paddles and HUD buttons share one path.

## Modules
| Path | Status | Responsibility |
|---|---|---|
| `src/events.ts` | Stage 1 | Typed event bus and shared event types |
| `src/controls/` | Stage 1 | One input source per device; `InputManager` mounts exactly one |
| `src/physics/` | Stage 1 | Bicycle model with understeer, grip limit, weight transfer, self-canceling signals, 5 s rewind |
| `scripts/build_nordic_cx90.py` | Stage 2 | Blender script that builds and checks `public/models/nordic_cx90.glb` |
| `src/world/TestGrid.ts` | Stage 1, temporary | Asphalt test area with 50-ft markers |
| `src/world/VehicleRig.ts` | Stage 1 | Animates any model that follows the mesh names; includes the placeholder SUV |
| `src/world/loadVehicleModel.ts` | Stage 2 | Loads a car's `.glb` and frees replaced models |
| `src/world/CameraRig.ts` | Stage 2 | Chase and cockpit cameras with look-around |
| `src/world/` streamer, sky-ring, Smart Bubble | Planned | See below |
| `src/rules/` | Planned | Scoring and audio feedback |
| `src/modes/` | Planned | Tutorial Planner, Guided GPS, Exam GPS, Free Drive, Ghost Instructor |
| `src/ui/` | Stage 1 (partial) | Mode selector, debug HUD, rewind button |

## Vehicle model contract
Coordinates and mesh names are defined in [CLAUDE.md](CLAUDE.md). In addition:
- Each named part has its own pivot: wheels at the hub, steering wheel at the column center with local +Z along the column axis.
- `VehicleRig` parents everything except the wheels to a suspended group, so the body leans while the tires stay planted.
- `nordic_cx90.glb` is generated, so edit `scripts/build_nordic_cx90.py` rather than the model. Its dimensions must match `src/physics/vehicles.ts`. To rebuild (Blender 4.0 or newer):
  `blender --background --factory-startup --python-exit-code 1 --python scripts/build_nordic_cx90.py`
- `src/main.ts` shows the placeholder SUV until the `.glb` loads, and keeps it if loading fails.
- `Dash_GPS_Screen` is one 16:9 quad with its own material and 0-1 UVs. To draw on it, set a `CanvasTexture` with `flipY = false` and `colorSpace = SRGBColorSpace` as its map.
- `Dash_Mascot` is optional, so code must handle it being absent. `loadVehicleModel` hides it on load; a Gold score will unlock it later. Leave it out with `INCLUDE_MASCOT = False` in the script.

## Planned systems
- **Tile streaming:** keep the 3x3 tiles around the car loaded from `public/tiles/`, and dispose of the rest.
- **Cascades sky-ring:** distant mountain horizon that follows the camera.
- **Smart Bubble:** traffic and pedestrians exist only near the player, using pooled instances.
- **Scoring:** every maneuver earns Gold (100%), Green (80%), Yellow (50%) or Red (0%), with Web Audio/TTS feedback.
- **HUD layers:** three event-driven layers totaling under 15% of the screen, clear of the center windshield.

## Roadmap
1. **Stage 1:** playable driving skeleton on a test grid.
2. **Bend Starter Slice:** one playable district.
3. **Rules and modes:** DMV scoring, tutorials, GPS modes, Ghost Instructor.
4. **Expansion:** 3x3 streamed tiles to the full city and Highway 97.
5. **Release:** GitHub Pages hosting with offline PWA support.
