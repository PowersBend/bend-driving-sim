# Architecture

## Data flow
```
controls/InputManager --DriveInput--> physics/VehiclePhysics --VehicleState--> world/ (rig, cameras)
        |                                      |
        +---- action events ----+              +--telemetry event--> ui/ (later: rules/, modes/)
                                v
                     events.ts <--> main.ts (wiring)

world/TrafficManager, PedestrianManager --TrafficQuery, PedestrianQuery--> rules/ (yielding)
modes/TextbookDriverAI --DriveInput--> its own VehiclePhysics
```
- Physics runs at a fixed 120 Hz. Rendering interpolates between the last two states, so handling does not depend on frame rate.
- `DriveInput` is the same for every device: steer (-1 left to +1 right), throttle and brake (0 to 1), and whether steering is analog.
- `LookInput` (look keys, pointer drag, D-pad, gamepad stick) goes from `InputManager` to `CameraRig` through `main.ts`. `LookControls` runs beside whichever source is active and is disposed with it. In touch mode, look drags must start in the top 60% of the view. D-pad layouts live in the `GamepadInput` profiles.
- The control mode is detected, not asked for: a connected wheel or gamepad, else touch on a coarse pointer, else keyboard (`controls/detectMode.ts`). It follows a pad being plugged in or out until the driver picks a mode in the Controls panel. `main.ts` emits `modeChanged`.
- Shifting is in `VehiclePhysics`, so every control mode gets it: stop, release the brake, then hold it to back up (about 12 mph at most), and press gas at rest to drive. Holding the brake through a stop never shifts. In Reverse the camera looks behind unless the driver is looking elsewhere. The ghost has `autoShift` off.
- One-shot commands (signals, rewind, camera, gear, HUD, map) travel as `action` events, so keys, paddles and HUD buttons share one path.

## Modules
| Path | Status | Responsibility |
|---|---|---|
| `src/events.ts` | Stage 1 | Typed event bus and shared event types |
| `src/controls/` | Stage 1 | One input source per device; `InputManager` mounts exactly one |
| `src/physics/` | Stage 1 | Bicycle model with understeer, grip limit, weight transfer, self-canceling signals, 5 s rewind |
| `scripts/build_nordic_cx90.py` | Stage 2 | Blender script that builds and checks `public/models/nordic_cx90.glb` |
| `scripts/bake_bend_tiles.py` | Stage 3 | Bakes OpenStreetMap and elevation data into `public/tiles/` and `cascades_horizon.glb` |
| `src/world/TileStreamer.ts` | Stage 3 | Loads the 3x3 tiles around the car; answers ground-height queries |
| `scripts/build_traffic_fleet.py` | Stage 7B | Blender script that builds `public/models/traffic/` |
| `src/world/FoliageManager.ts` | Stage 8B | Ponderosas, street trees and shrubs, instanced: simple ones by block, detailed ones near the camera |
| `src/world/BuildingMaterials.ts` | Stage 8B | Painted brick, stucco, basalt, cedar, siding, shingles and reflective windows |
| `src/world/groundMaterials.ts` | Stage 8B | Painted grass, sidewalk joints and lot concrete |
| `src/world/environment.ts` | Stage 7B | Sky picture for reflections, and the river's rippling material |
| `src/world/streetSigns.ts` | Stage 7B | Street-name blades: one shared picture, one mesh |
| `src/world/craneFit.ts` | Stage 7B | Closest tilted view that keeps the car, junction and flag on screen |
| `src/world/personModel.ts`, `loadTrafficModels.ts` | Stage 7B | Jointed low-poly people; loads the traffic models |
| `src/world/HorizonRing.ts` | Stage 3 | Sky dome and Cascades skyline that follow the camera |
| `src/world/navTypes.ts` | Stage 3 | Types for the tile nav files |
| `src/world/cityMap.ts` | Stage 3 | Whole-city roads and landmarks for the map, and click-to-road spawn picking |
| `src/world/VehicleRig.ts` | Stage 1 | Animates any model that follows the mesh names; includes the placeholder SUV |
| `src/world/loadVehicleModel.ts` | Stage 2 | Loads a car's `.glb` and frees replaced models |
| `src/world/CameraRig.ts` | Stage 2 | Chase and cockpit cameras with look-around; head turns follow a smooth spring |
| `src/physics/buildingCollision.ts` | Stage 5 | Pushes the car out of building outlines and slides it along walls |
| `src/world/laneGraph.ts` | Stage 5 | Which lanes lead where; drivable paths shared by traffic and the ghost |
| `src/world/TrafficManager.ts` | Stage 5 | Smart Bubble cars and cyclists, instanced; answers right-of-way questions. Shapes are in `trafficModels.ts` |
| `src/world/PedestrianManager.ts` | Stage 5 | Sidewalk walkers and crosswalk crossers, instanced |
| `src/world/sidewalks.ts` | Stage 5 | Which stretches of sidewalk are clear of every street, and which crosswalks are at an intersection |
| `src/world/signalPhases.ts` | Stage 4 | Signal timing as a pure function of time, shared by the lights and the rules |
| `src/world/IntersectionProps.ts` | Stage 4 | Instanced stop signs, yield signs and signal heads for the loaded tiles |
| `src/rules/OregonRulesEngine.ts` | Stage 4 | Follows the car through junctions, roundabouts and lanes, and emits `score` |
| `src/rules/rules.ts` | Stage 4 | Tier thresholds and ORS citations |
| `src/rules/RoadContext.ts` | Stage 4 | Nav data near the car, indexed for the rules |
| `src/rules/InstructorFeedback.ts` | Stage 4 | Synthesized relay clicks and chimes, mascot unlock. Nothing is ever spoken |
| `src/modes/TextbookDriverAI.ts` | Stage 5 | Ghost instructor (`G`); drawn with `world/ghostModel.ts` |
| `src/controls/PlannerPointer.ts` | Stage 6 | Planner mouse, touch and keys; mounted in place of the driving controls |
| `src/modes/SketchPlanner.ts` | Stage 6 | Planner state: sketch, pins, preview, drive; also the planning step of a lesson |
| `src/modes/planPath.ts` | Stage 6 | Matches a sketch to lanes, builds the spline, judges pin placement |
| `src/modes/PlanGrader.ts` | Stage 6 | Compares driving with the learner's pins |
| `src/world/PlanOverlay.ts` | Stage 6 | Route ribbon and pin markers |
| `src/ui/PlannerToolbar.ts` | Stage 6 | Sketch Route button (off by default), pin chips and planner buttons |
| `src/modes/lessons.ts` | Stage 7 | The six tutorials as data: place, staged traffic, light, hazards, coaching |
| `src/modes/TutorialCourse.ts` | Stage 7 | Mode 1: plan, start traffic, GO, coaching card; progress |
| `src/modes/missions.ts` | Stage 9 | The four guided drives and the Road Test as data: start, goals, first light, people to send |
| `src/modes/ExamRoute.ts` | Stage 7 | Mode 2: plans and follows a mission's route, report card, replay paths |
| `src/modes/CoPilot.ts` | Stage 9 | Works out the cue for the next junction and what to highlight; holds the two training switches |
| `src/world/SightlineOverlay.ts` | Stage 9 | Draws the blinker zone, rings on who to yield to, and dual-left guide arcs |
| `src/ui/CoPilotBanner.ts` | Stage 9 | The one-line cue at the top of the windshield |
| `src/world/LessonMarkers.ts`, `Breadcrumbs.ts` | Stage 7 | Hazard rings and flag; route chevrons on the pavement |
| `src/ui/ModeHub.ts` | Stage 7 | Mode switch and first-visit welcome card |
| `src/ui/LessonPanel.ts` | Stage 7 | Lesson list, GO bar, coaching card, freeform sketch switch |
| `src/ui/ExamBar.ts`, `ReportCardModal.ts`, `DashGps.ts` | Stage 7 | Mission menu, directions and Finish & Grade; report card; dashboard GPS picture |
| `src/ui/` | Stage 1 (partial) | Controls panel, debug HUD, rewind and demo buttons, city map (`CityMap.ts`), score toast (`ScoreToast.ts`) |

## City map
- `M` or the Map button opens it. Driving pauses and nothing is rendered behind it. It is a user-opened overlay, so the HUD coverage limit does not apply.
- It loads every tile's nav file on first opening. `main.ts` passes the loader to `ui/CityMap.ts`, which imports only types from `world/`.
- Clicking near a road emits `spawnRequested`. The car takes the nearest lane's direction of travel, so the side of a two-way street picks the direction.
- Landmarks are world coordinates in `cityMap.ts`.

## Vehicle model contract
Coordinates and mesh names are defined in [CLAUDE.md](CLAUDE.md). In addition:
- Each named part has its own pivot: wheels at the hub, steering wheel at the column center with local +Z along the column axis.
- `VehicleRig` parents everything except the wheels to a suspended group, so the body leans while the tires stay planted.
- `nordic_cx90.glb` is generated, so edit `scripts/build_nordic_cx90.py` rather than the model. Its dimensions must match `src/physics/vehicles.ts`. To rebuild (Blender 4.0 or newer):
  `blender --background --factory-startup --python-exit-code 1 --python scripts/build_nordic_cx90.py`
- `src/main.ts` shows the placeholder SUV until the `.glb` loads, and keeps it if loading fails.
- **Traffic models** are generated too: edit `scripts/build_traffic_fleet.py` and run it the same way (add `-- --preview folder` for pictures). Its `SIZES` must match `KINDS` in `trafficModels.ts`. The `Paint` material takes each car's color; wheels and working lamps are drawn by `TrafficManager`. The simple box shapes stay as the fallback.
- `Dash_GPS_Screen` is one 16:9 quad with its own material and 0-1 UVs. To draw on it, set a `CanvasTexture` with `flipY = false` and `colorSpace = SRGBColorSpace` as its map.
- `Dash_Mascot` is optional, so code must handle it being absent. `loadVehicleModel` hides it on load; an all-Gold lesson or a 100% report card shows it until the page is reloaded. Leave it out with `INCLUDE_MASCOT = False` in the script.

## World map
- **Frame:** +X east, +Y up, +Z south. Heading 0 faces south and grows toward east.
- **Rebuild:** `pip install -r scripts/requirements.txt`, then `python scripts/bake_bend_tiles.py`. Edit the script, never the tiles. Downloads are cached in `scripts/.cache/`; delete it to fetch newer map data.
- **Expand:** widen `BOUNDS` in the script and rebake. Never change `ORIGIN`, because tile numbers count from it.
- **Tile meshes:** `Ground`, `Surfaces`, `Water`, `Sidewalks`, `Roads`, `Markings`, `Buildings` and `Windows`. `TileStreamer` gives them shared materials.
- **Vertex colors:** all but `Windows` have them. The alpha is never transparency: on buildings it is the wall material (`SURFACES` in `BuildingMaterials.ts`), and on sidewalks the way the street runs, so joints cross it.
- **Windows** are stored as two opposite corners each and become rectangles on loading, to keep the tiles small.
- **Ground colors:** sidewalks are gray with a raised pale border along the back; building lots, alleys and parking are dark weathered asphalt; driveways are pale concrete, so they do not blend into the street. Street trees in lots stand in squares of grass. Business land more than about 14 m from a building is left as vacant grass.
- **Downtown buildings:** `Facade` in the baker. Floors (1 to 3 unless mapped), finish, roofline and shop fronts are picked at random from the map id, so a rebake gives the same street. Neighbors never share a color. Only walls that face a street with nothing in between get shops; awnings hang 2.55 m up or higher and are not solid, and neither set-back entries nor awnings change the collision outline.
- **Nav files:** a link appears whole in every tile it touches, so merge tiles by link `id`. Controls, crosswalks, signal zones and building outlines appear once.
- **Sidewalks** stand 0.15 m above the road, stop at driveways and slope down to every crosswalk. `TileStreamer.heightAt` reads their triangles, so tires and feet meet what is drawn.
- **Plants** are placed by `plant()` in the baker and listed in the nav files. Branches never reach a road, sidewalk, building or water. Corners stay open, and pines stand 8 m back from streets so they do not hide them from the planning camera. They are scenery: a car passes through.
- **Water** lies 0.6 m down, in a bed cut into the ground. Its outlines are in the nav files' `water`, minus every road that crosses, and stop the car like building walls.
- **Divided all-way stops:** two all-way junctions less than 15 m apart, such as NE 4th & Olney, become one control with no sign in the middle.
- **After a rebake,** run `npm test`: it checks that each lesson's `start` is still in the middle of its lane and that its approach ids still work.
- **Crosswalks:** mapped ones, plus an unmarked one on each street leg of a junction that has none and is crossed by a differently named street, since Oregon law puts a crosswalk at every intersection. The added ones never move a stop line.
- **Building outlines:** the walls as drawn, simplified. Open canopies (`building=roof`) are left out, so they can be driven under.
- **Guesses:** OpenStreetMap often omits lane counts, speed limits and turn lanes. Filled-in values have a source of `inferred`, and scoring must not penalize a driver on those alone. Flashing yellow arrows are inferred unless an override confirms them.
- **Overrides:** `ROUNDABOUT_OVERRIDES` and `STREET_OVERRIDES` correct the map, with a source of `override`. Reed Market & Bond has two lanes. 3rd Street has two through lanes each way, a center left-turn lane and flashing yellow arrows, confirmed by a local driver.
- **Elevation:** town is flat. Pilot Butte uses real elevations, and overpasses rise 6 m. On hills, `TileStreamer.heightAt` reads the drawn pavement, which lies above the draped ground. Height tilts the car and camera but does not affect handling yet.
- **Horizon:** traced from real elevations, so peaks sit on their true bearings. Heights are exaggerated 1.8x.
- **License:** the on-screen "© OpenStreetMap contributors" credit is required.

## Scoring
- `main.ts` calls `rules.step` once per physics step, so `rewind` restores both together and takes back scores from the rewound seconds. Signals run on the same clock.
- **Signals:** 90-130 ft is Gold, 50-200 ft is Green, and any other matching signal is Yellow. No signal, or one that starts mid-turn, is Red. The law asks for at least 100 ft, so the coach says so below that. If the last turn left under 90 ft of road, the thresholds scale to the room there was.
- **Stops:** judged from 6 m before the line to 3 m past it. Any roll under 5 mph is Yellow. Turning on red after a stop is legal (ORS 811.360): right, or left onto a one-way street.
- **Dual left turns (ORS 811.340(1), 811.370):** where the map has several left-turn lanes side by side, the car's outline is followed through the turn. Staying in its lane is Gold, drifting over the dashed line is Yellow, and cutting into the next lane is Red. Only NE 15th & Highway 20 has one so far. `Route` follows the same mapped guide.
- **Approach memory:** a stop behind the line, or a signal still on within 15 m of the junction, counts until that junction is behind the car, even if the driver pauses again or the signal clicks off. Signaling the other way, canceling farther back, or not yielding is still marked down.
- **Not graded:** turns into driveways and parking lots, and lane changes on roads whose lanes are inferred. Inferred signals and arrows never score Red.
- **Yielding:** `TrafficManager` is the `TrafficQuery` and `PedestrianManager` the `PedestrianQuery` passed to `OregonRulesEngine`. Without them, flashing yellow turns and crosswalks are not graded, and roundabouts are graded on the exit signal only.
- **Crosswalks (ORS 811.028):** someone counts when in the car's lane or the one beside it, or within 6 ft when turning at a pedestrian signal. The far side of a safety island does not count. Someone who steps out too late to stop for is not graded.
- **Tests:** `npm test`. They drive a synthetic crossroads and the baked Reed Market & Bond roundabout.

## Co-Pilot
- `CoPilot` looks along whatever path is being followed (mission, lesson or route) and emits one `cueChanged` line about 150 to 200 ft before a junction. It reads `TrafficManager` and `PedestrianManager` for who has priority, so the cue and the score cannot disagree about who goes first.
- **Co-Pilot Cues** and **Sightline Highlights** are switches in the Controls panel, on by default and saved under `bend-sim.training`. The Road Test turns both off and locks them.
- All coaching is on screen. The only sounds are relay clicks and chimes.

## Smart Bubble
- Cars and cyclists live within 350 m of the player, pedestrians within about 170 m. All are instanced and step at 60 Hz, on the signal clock.
- Traffic Density in the Controls panel sets the vehicles: Off, Light or Bend Rush. Pedestrians stay on at every setting, for crosswalk practice.
- Traffic brakes for the player and never collides with them. Pedestrians wait, hold or step back rather than be run over.
- Walkers stay on sidewalk stretches that touch no street pavement, and turn back at corners. Driveways and alleys do not interrupt a sidewalk.
- People cross only at street intersections, so painted mid-block crosswalks stay empty. They pause 1.5 to 3 s at the curb, then need every moving car to have room to stop. At signals they also wait for a green on the traffic alongside.
- Traffic follows lanes chosen one junction ahead, and does not change lanes mid-block.
- Rewind restores traffic and pedestrians from snapshots taken ten times a second.

## Building collision
`VehiclePhysics.collider` checks the car's corners against outlines, and outline corners against the car. A squarer hit than about 60 degrees stops the car; a shallower one turns it along the wall. If no push frees it, it returns to its last clear pose, so it cannot wedge.

## Ghost instructor
It drives a second `VehiclePhysics` with ordinary steering and pedal inputs, and is never graded or collided with. A test has the rules engine grade it across the baked map and expects all Gold, so a change to the rules or the lane paths shows up there.

## Route planner
- **Pausing:** physics, traffic, pedestrians and the signal clock stop while it is open, and stay stopped until the camera is back down. Like the map, it is a user-opened overlay.
- **Matching:** a shortest-path search over (sketch point, lane) finds the connected legal lanes nearest the sketch. `PlannedPath` is a Catmull-Rom spline through points on their centerlines, and has the same `DrivePath` interface as `Route`, so the ghost can drive either.
- **Distances:** a pin marks where the front bumper should be. Signal feet are measured to where the rules engine measures them, the stop line or junction edge, not the apex. Tiers come from `rules/rules.ts`. Slight bends the engine does not grade as turns need no signal.
- **Preview:** the ghost signals only where the pins say, but obeys every sign and light. The street is empty and the lights run on a separate clock, so the real one does not move.
- **Grading:** `PlanGrader` answers "did I do what I planned?" and never enters the Oregon average. `OregonRulesEngine` grades the same drive separately. Rewind restores both.
- **Tests:** sketches across the baked map are pinned, driven by the ghost and graded by both graders.

## Game modes
`main.ts` holds the mode (`gameModeSelected` in, `gameModeChanged` out). Free Drive is the default. Anything else that has the screen (lesson, report card, replay) suspends the driving controls through `holdDriving`.

**Tutorials (`P`).** A lesson is data in `lessons.ts`, so add one there.
- Its traffic is staged: `TrafficManager.stage` and `PedestrianManager.stage` place exactly the listed road users, so Retry repeats the scene. Nobody else spawns until `unstage`, or until the time limit after "Drive This Scene".
- It runs on its own signal clock, event bus and `OregonRulesEngine`, so practice never changes the learner's Oregon average.
- `TextbookDriverAI.startLesson` drives the plan literally: it obeys lights and keeps its distance in its lane, but stops, yields and signals only where pinned. Stop, Yield and Check Bike Lane pins are gates that wait for GO.
- The run ends before anyone could touch, so a lesson never shows a crash.
- Passing needs the flag reached, no Yellow or Red, and no key pin left out. Lesson 6 unlocks after lessons 1 to 5. Progress is in `localStorage` under `bend-sim.course`.
- Planning a lesson, a drag moves the map unless it starts on the car (or follows a tap on it), which draws the route. `SketchPlanner.press` answers whether it took hold of anything, and `PlannerPointer` pans if not. The freeform sketch tool still draws from anywhere.
- Lessons start about 38 m before their line, with the flag about 25 m past the exit. After changing `back` or `length`, copy the new `start` from `sceneFor`; a test compares them.
- The camera plans from the closest view that centers the car, junction and flag. Hazards only decide which side it looks from (`craneFit.ts`). It follows at 30 m while the car moves, and backs off while it waits for GO, so the gap can be judged.

**Guided Drives & Road Test.** Each mission in `missions.ts` is a start and a list of goals (turn, pass, enter or leave a roundabout). `planExam` finds the shortest route through them in order, over the whole city's nav files. More than 25 m off the route, it replans the goals that are left.
- `firstLight` starts the signal clock so that the first light has just turned red, or flashing yellow, as the car arrives. `extras` send one walker or cyclist at the right moment.
- Guided drives give feedback as usual. The Road Test holds it until the report card. A pass needs the whole route, 80% or more, and no Red.
- Times on the cards are the textbook driver's, with room for a learner on the Road Test. A test drives all five in traffic and expects no misses.
- "Watch Ghost Replay" is not a recording: the textbook driver takes the same stretch in live traffic, on its own clock.

## Lighting
Filmic (ACES) tone mapping with soft shadows. `environment.ts` paints one sky, with rooftops and pines, that shiny materials reflect; it does not reflect live buildings. Lamps, overlays and the painted sky set `toneMapped: false` to keep their exact colors.

## Hosting and offline use
- Pushing to `main` runs `.github/workflows/deploy.yml`: tests, build, then GitHub Pages. The repo's Pages source must be set to GitHub Actions.
- `vite.config.ts` takes the base path from the repo name in the workflow, and uses a relative one elsewhere.
- The service worker caches every model and tile, about 42 MB, on the first visit. A new version takes over once every open copy is closed, so a tester who sees an old one should close the app and open it again.
- `npm run dev` has no service worker. Use `npm run build` and `npm run preview` to try offline use.

## Planned systems
- **HUD layers:** three event-driven layers totaling under 15% of the screen, clear of the center windshield.

## Roadmap
1. **Stage 1:** playable driving skeleton on a test grid.
2. **Stage 2:** Nordic CX90 model and look-around cameras.
3. **Stage 3, Bend Starter Slice:** streamed tiles from Downtown to Pilot Butte and Reed Market, with nav data.
4. **Stage 4, rules:** DMV scoring and audio feedback.
5. **Stage 5, a living town:** traffic, cyclists, pedestrians, solid buildings and the Ghost Instructor.
6. **Stage 6:** the Sketch-to-Spline planner.
7. **Stage 7, modes:** intersection tutorials, the guided route and exam with a report card, and the mode switch.
   **Stage 7B:** closer tutorial camera, approach memory, sculpted traffic and people, street signs, curbs, the river, and lighting.
   **Stage 8A, beta:** click-the-car drawing, closer lessons in plain English, one-piece tail lamps, offline app and GitHub Pages.
   **Stage 8B:** grass, trees, sidewalk and lot contrast, and building textures.
   **Stage 8C:** downtown building variety, storefronts and awnings, sidewalk borders, and weathered lots.
8. **Stage 9, driving mentor:** five short missions, silent Co-Pilot cues, sightline highlights, dual-left lane discipline and firmer brakes.
9. **Expansion:** the full city and Highway 97, by widening the baker's bounds.
10. **Release:** after the beta.
