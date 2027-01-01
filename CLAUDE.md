# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Browser-based modular synthesizer — a spiritual homage to the patch-cord modular tradition, not a clone of any specific hardware. Users drop modules on an SVG canvas, patch them with virtual cables (output → input), tweak params, and hear the result through the Web Audio API. The goal is usable sound design — accurate workflow and sonic character, not cycle-accurate DSP.

**The goal is all 109 modules in the manual, with room to extend them and add our own.** The app also opens the original's `.pch` patches, to sound approximately similar. `docs/ROADMAP.md` says what exists, what is next, and which gaps are known. It is the only planning document: update it in the same PR as the work.

**The manual is the source of truth for module shape** — params, ranges, IO, behaviour, panel. "Homage, not a clone" covers only how the audio is produced inside a module (Web Audio approximations are fine), never a missing or changed feature. In order of authority:

1. The two PDFs in `sourcemats/`: the full v3.0 manual, which also covers signals, cables, curves and headroom, and the module-reference excerpt. They are git-ignored, so they exist only in the main checkout, not in worktrees.
2. `sourcemats/BORED_MODULAR_DESIGN.md` (each module's params and ports) and `sourcemats/MODULE_LAYOUTS.md` (panels in words), both written from the PDFs.

Where a module differs from the manual, that is a gap to fix, unless the roadmap's "Decided" list says otherwise. The manual is the least a module does, not the most: longer ranges, extra controls and new modules are welcome once Matthew agrees to them, as long as some setting still gives the original behaviour (roadmap, "Going beyond the original").

Built with Create React App, React 18, no extra runtime deps. The published name is "bored modular".

## Commands

```bash
npm install
npm start        # dev server at localhost:3000
npm run build    # production build to build/
CI=true npm test # layout and signal-level tests (single run)
```

Tests sit beside the source as `src/*.test.js`: panel layout (every module, built against a stubbed AudioContext), signal levels, pitch, patch migration, zoom, numbering, toolbar, knob arrows and the featured demo. They run on small stand-ins for Web Audio (new tests use `src/testAudio.js`), so sound itself is still checked in the browser. No lint script and no typecheck. Node ≥ 16. Every push to `main` deploys the live site, and the deploy does not run the tests.

## Architecture

The app is split across the source files below. Two parallel systems stay in sync: an imperative AudioEngine (Web Audio graph) and React state (SVG render).

```
src/
├── index.js                  # CRA entry, renders <BoredModularEmulator />
├── AudioEngine.js            # AudioEngine class — all _create*() methods, connect/disconnect, setParam
├── PolyEngine.js             # Several voices: a copy of the patch in an AudioEngine each. What the canvas talks to
├── morphs.js                 # Morph groups: how far each knob moves with its group or with the mod wheel
├── voiceAllocator.js         # Which voice plays a key
├── portamento.js             # The patch's own portamento: its times, and reading it from a file
├── moduleDefs.js             # MODULE_DEFS (UI metadata) + TOOLBAR_GROUPS (toolbar order)
├── modulePanels.js           # PANELS: where every control sits, measured from the manual's pictures
├── moduleNames.js            # The number after each module's name: OscA1, OscA2
├── moduleLayout.js           # Pure geometry — resolves a panel to positions, module height, old-patch migration
├── dropSnap.js               # Where a dropped module lands next to another, and what makes room for it
├── canvasView.js             # Pan and zoom arithmetic: screen to canvas, zoom steps, keeping the patch in view
├── envelopeTimes.js          # The 128 positions of an envelope's time knob, and the shapes of its stages
├── lfoRates.js               # LFO rates: from a knob position to Hz or a ratio, and back; engine and panels share it
├── keyTracker.js             # Which keys are down, from the computer, the piano under a Keyboard or MIDI, and the pedal and pitch wheel
├── midiInput.js              # MIDI devices and their messages, passed on to the key tracker and the clock tracker
├── midiClock.js              # The clock of a MIDI device: which device leads, and where each is in its song
├── audioInput.js             # The microphone: permission, one stream for every AudioIn, and what went wrong
├── units.js                  # The signal scale: what a note is on a cable
├── patchMigration.js         # Updates old patches on load: signal scale, tuning, triggers, clocks, the Chorus's single output, where envelopes start, and our old Filter and Envelope
├── pchImport.js              # Reads a .pch file into a patch of ours, places its modules, and says what differs
├── pchModules.js             # What every module, jack and control of a .pch file is here
├── ImportReport.jsx          # The message with those differences
├── filterCurves.js           # FilterBank bands, vowels, and what the equalizers, FilterF and Phaser do to a frequency; engine and graphs share it
├── dynamics.js               # What Compressor and Expander do to a level, and the 67 positions of their ratio knob
├── shaping.js                # What Clip, Overdrive, WaveWrapper and Quantizer do to a sample; engine and graphs share it
├── ModuleMenu.jsx            # Right-click menus: on the background, with placing what it chose, and on a module (Grab, Delete)
├── ModuleToolbar.jsx         # The strip along the top: group tabs, and an icon per module
├── PanelControls.jsx         # SVG parts: knob, display, button, arrows, graph, jack, printed face
└── BoredModularEmulator.jsx   # React components (Scope, sequencer widgets, ModuleNode, CableSVG) + main app
```

### AudioEngine (imperative)

`class AudioEngine` owns the Web Audio graph of one voice. The canvas holds a `PolyEngine` in a `useRef`, so it persists across renders (see "Voices"). Key shape:

- `this.ctx` — single `AudioContext`, lazily initialised on first user interaction (autoplay policy)
- `this.modules` — `Map<id, AudioModuleObject>` where each module exposes:
  - `node`, `outputNode`, `_nodes[]` (for cleanup)
  - `outputs: { portName: AudioNode }` — sources you connect *from*
  - `inputs: { portName: AudioNode | AudioParam }` — destinations you connect *to*.
  - `params: { name: { value, min, max, audioParam?, options?, label } }` — UI-facing param defs, optionally bound to an `AudioParam`
  - Optional method hooks: `playNote()`/`releaseNote()` (Keyboard), `_baseFreq(params)` (anything tuned, see "Pitch")
- Final chain: modules → user patches → `Output` → `masterGain` → `analyser` → `ctx.destination`
- `Output` plays `InL` on the left and `InR` on the right. A cable in only one of them plays on both sides (`_updateSides`), so a mono patch stays in the middle
- **CVA:** an output module set to CVA leaves `masterGain` for the shared `_bus("cva")`, which every `PolyAreaIn` reads (`_updateDest`). That send is not a cable, so it sits on the module as `_send`, and `_loops` and `_openLoops` count it as one
- **AudioIn:** `engine.mic` (`audioInput.js`) feeds `_bus("mic")`. Whether it is on is never a param, so no patch can turn it on. Removing the last AudioIn turns it off

### Voices

A patch with several voices is copied whole for each, as in the original. `PolyEngine.voices` are `AudioEngine`s; the first is the lead, whose context, volume, buses, key tracker and microphone the others share.

- **Change modules through `PolyEngine`, never on a module directly**, or only one voice changes: `setParam`, `connect`, `setMute`, `editPattern`. Its `modules` are those of the voice played last, for lights and steps, and only to read.
- **Morph groups and the mod wheel** (`morphs.js`) live in `PolyEngine`. A morphed param holds where the knob ends up in the engine, while the canvas shows and saves where the knob stands. `setParam` takes the knob's own place. A `link` is a knob the wheel turns itself, and `onTurn` tells the canvas. Ranges are saved as two values of the param (`morphs` in a patch), so a migration that changes a param must change them too.
- With one voice, keys work as they do in a single `AudioEngine`. With more, `voiceAllocator.js` picks the voice for each key. Modules with `hearKey` hear every key in every voice.
- `setVoices(n)` is what is asked for; `_allowed()` is what fits (`MODULE_COPIES`). A patch with a PolyAreaIn, or with modules marked `common` by the `.pch` reader, stays at one until the common area exists.
- A new voice is made by `copyLead()`, from params, mutes, sequences and cables. State a module keeps anywhere else needs adding there.
- **Mono** on an LFO wires the lead's into every voice (`_updateMono`). Without it the other voices' LFOs start at a random point.
- Patches save `voices`, and the last note of each voice in `restNotes` and `restVelocities` (`savedNotes()`).

### React state (declarative)

`BoredModularEmulator` holds:
- `modules` — `[{ id, type, x, y, params }]` (canvas-space x/y, serialisable param snapshots)
- `connections` — `[{ fromId, fromPort, toId, toPort, color }]`
- `view` (pan and zoom), `dragging`, `cableDrag`, `mousePos` — interaction state
- `seqFrame` — 66ms tick counter to refresh sequencer step LEDs (~15fps)

React state drives the SVG render; AudioEngine drives the audio. `handleParamChange` writes both. Patch save/load is implemented (localStorage + JSON export/import via `loadPatchData`). The empty canvas links to two demos in `src/demos/`, which every visitor can play: the featured `polyphonic-drift.json`, and `vowel-glide.json`, which shows VocalFilter and FilterF.

### Module system — definition lives in two places

Each module is defined in **both** `moduleDefs.js` (UI metadata: label, color, category, port names) **and** `AudioEngine._create<Type>(id)` (the audio graph + params). Adding a module requires:

1. Entry in `MODULE_DEFS` (`moduleDefs.js`)
2. Its place in `TOOLBAR_GROUPS` (`moduleDefs.js`), which follows the manual's ten groups, and an icon in `ICONS` (`ModuleToolbar.jsx`)
3. `_create<Type>(id)` method on `AudioEngine` — return `{ id, type, node, outputNode, outputs, inputs, params, _nodes }` plus any system-specific fields (`...this._tuning(pitch)`, `_held`, etc.)
4. `case "<Type>":` in `AudioEngine.createModule()` switch
5. If the module needs cross-param updates, add a branch in `setParam`
6. A `PANELS` entry (`modulePanels.js`). Without one the module still works: everything lands in the strip

**`.pch` files:** `pchModules.js` lists each module's jacks and controls in the file's order. When a module gains a control, port or range the original has, update its entry there too, and remove its `gap` or `near`. Nothing may be dropped without a line in the message: `readPch` must also leave out whatever `connect()` would refuse. `readPch` throws before the open patch is touched. The format is described at `jMod/docs/patch303.htm` in github.com/wesen/nmedit; other people's tables and patches stay out of the repo, because of their licences.

**Changing a module that saved patches use:** a renamed param is dropped silently on load, a cable to a renamed port is lost, and a value outside a narrowed range is clamped. Add a migration (`patchMigration.js`, `loadPatchData`), and update `examples/` and `src/demos/`.

### Modules (109 total, by category)

The manual has 109. `docs/ROADMAP.md` lists the ones still missing.

- **Oscillators** (16): `OscA`, `OscB`, `OscC`, `MasterOsc`, `SpectralOsc`, `FormantOsc`, `OscSlvA`–`OscSlvE`, `OscSlvFM`, `OscSineBank`, `Noise`, `PercOsc`, `DrumSynth`
- **Filters** (10): `FilterA`/`FilterB` (6 dB lowpass/highpass), `FilterC` and `FilterD` (3-output LP/BP/HP, static and dynamic), `FilterE` (12/24 dB slope), `FilterF` (analog-style ladder that can oscillate), `VocalFilter` (vowels), `FilterBank` (14 bands), `EqMid`, `EqShelving`
- **Modulators** (24): `ADSREnv`, `ADEnv`, `ModEnv`, `AHDEnv`, `MultiEnv`, `EnvFollower`, `LFOA`, `LFOB`, `LFO` (the manual's LFOC), `LFOSlvA`–`LFOSlvE`, `ClkGen`, `ClkRndGen`, `RndStepGen`, `RandomGen`, `RndPulsGen`, `PatternGen`, `EventSeq`, `CtrlSeq`, `NoteSeqA`, `NoteSeqB`
- **Level** (13): `Amplifier` (fixed-gain), `GainControl` (VCA), `Mixer3`, `Mixer8`, `XFade`, `Panner`, `Fade1to2`, `Fade2to1`, `LevMult`, `LevAdd`, `OnOff`, `Switch4to1`, `Switch1to4`
- **Effects** (16): `Delay`, `ShortDelay` (flanger), `Chorus`, `Shaper`, `Clip`, `Overdrive`, `WaveWrapper`, `Quantizer`, `Diode`, `InvLevShift`, `RingMod`, `SampleHold`, `Phaser`, `Compressor`, `Expander`, `Digitizer`
- **Control** (10): `Constant`, `Smooth`, `PortamentoA`, `PortamentoB`, `NoteScaler`, `NoteQuant`, `KeyQuant`, `PartialGen`, `ControlMixer`, `NoteVelScal`
- **Logic** (10): `PosEdgeDelay`, `NegEdgeDelay`, `Pulse`, `LogicDelay`, `LogicInv`, `LogicProc`, `CompareLev`, `CompareAB`, `ClkDiv`, `ClkDivFix`
- **I/O** (10): `Keyboard` (playable), `KeyboardPatch` (latest key, one gate), `NoteDetect`, `KeybSplit`, `MIDIGlobal` (clock), `Output` (the manual's 2 outputs), `Output1`, `Output4`, `PolyAreaIn`, `AudioIn`

### Port semantics

- **Placement**: every jack's position comes from `PANELS` (see "Module panels"). A port the panel does not place goes in the strip underneath.
- **Red circles** = outputs. **Blue** = audio inputs. **Yellow** = modulation inputs (target an `AudioParam`).
- Cable drag is **bidirectional** — start from any port, the system normalises to output→input on drop. Same-type drops are rejected.
- Cables render *on top* of modules (SVG order: modules → cables → transparent port hit overlay last for reliable interaction over cables).
- `CableSVG` draws a cubic Bézier with calculated sag (gravity sim). Each cable gets a random hue. Double-click to remove.

### Signals and pitch

`docs/SIGNALS.md` is the design. Every cable carries one scale: **1 is 64 units**. A note is `noteSignal(midi)`, semitones from E4 divided by 64. LFOs, envelopes and gates reach 1 at full level.

- **`pitch-processor.js`** turns pitch signals into Hz. `_pitch(freq, limit)` makes one: patch pitch inputs into `.node`, drive an oscillator or filter from `.hz` (its own frequency is then 0), and use `.slv` as a `Slv` output. It holds pitch to ±64 semitones and filter frequency to ±128.
- Spread `...this._tuning(pitch, baseFreq)` into the module. `setParam` ends by calling `_retune`, which sets the processor's base from `_baseFreq(params)`.
- **Masters and slaves:** `Slv → Mst` is a real cable that carries the master's pitch, modulation included. A slave's own tuning counts from E4, so without a master it rests there. Grey cables fit nothing else, and ignore mute.
- **FM** stays in Hz and is added after the processor, so its depth does not grow with the note.
- **Inputs of other knobs:** `_travel(params, span)` makes a full signal move them through their whole travel. List such nodes in `_modTargets` to give the input a knob.
- **Loops:** Web Audio silences a loop without a delay, so `connect()` puts 128 samples of delay on the cable that closes one (`_loops`), and `_openLoops` takes it out again.

### Triggers

A module starts on what arrives at its own inputs: above 0 is high, and going from low to high is a trigger. `connect()` makes no calls for gates.

- `_triggered(name, jacks, outputs)` makes a processor that watches its inputs sample by sample. Return its `held` param as `_held`: the space bar raises it on every module (`triggerEnvelopes`).
- **`envelope-processor.js`** serves the Envelope group (`_envelope`): its `kind` lists the stages. The level drives the gain the audio passes through and leaves at `Env`; `follower-processor.js` is EnvFollower. `_updateAmped` tells it whether `Amp` has a cable. A restart continues from the current level, and `Retrig` works only while a gate is high.
- **`hit-processor.js`** makes the falling levels of PercOsc and DrumSynth, up to six. `_hits(targets, shape)` works out `[from, to, seconds]` for each from the params, and `setParam` refreshes them.
- **`logic-processor.js`** serves all ten Logic modules; `_logic(id, type, inputs, outputs)` makes one, and its `kind` is the module's type.
- **`control-processor.js`** serves the Control Modifiers that plain gains cannot do, and Sample&Hold; `_control(id, type, inputs, knobs)` makes one. PortamentoB jumps on the rise at `Jmp`, not while it is high: the manual's legato patch depends on that.
- **`lfo-processor.js`** serves the whole LFO group except ClkGen; `_lfo(id, type, kind, inputs, params, settings)` makes one, and `_tuneLfo` gives it a pitch processor for its rate. `settings` maps a param to a processor param through a function.
- **`digitizer-`, `phaser-` and `dynamics-processor.js`** (Compressor and Expander) are the other effects with a processor; `_effect(id, type, processor, inputs, outputs, params, settings)` makes one. `dynamics-processor.js` repeats the curves in `dynamics.js`, and `phaser-processor.js` the constants in `filterCurves.js`: change both.
- **LFO rates:** `speed` is a knob position, 0 to 127, not Hz. `masterRate` and `slaveRatio` (`lfoRates.js`) read it. A slave LFO checks for a cable at `Mst` (`_updateMastered`), because no signal there would mean E4.
- **Every key starts its note:** when one is still held, `playNote` drops the gate for 5 ms (`GATE_DROP`).

### Clock and sequencers

Both run in the audio engine and only know what arrives at their inputs. No page timers, no calls between modules.

- **`clock-processor.js`** counts samples: 24 and 4 pulses a beat, and `Sync` only when the clock starts or is reset. The first pulse of each comes together with `Sync`.
- **`midi-clock-processor.js`** is MIDIGlobal's: 24 pulses a beat and `Sync` every few beats, counted by itself, or on Ext one for each message the page posts. MIDI clocks reach it through `engine.midiClock` (`midiClock.js`) and the module's `hearClock`. `Sync` follows the position in the song; `Active` follows Start, Continue and Stop whatever the source.
- **`sequencer-processor.js`** serves all four sequencers. A rise at `Clk` plays the next step; `Rst` takes effect at the next clock. `_sequencer(id, type, lengths, pattern, rows)` makes one: `lengths` gives each output a gate length, or `null` to hold a value.
- **The pattern lives on the module** (`_values`, `_pitchValues`, `_gatePattern`, `_triggers1`/`2`), where the panel edits it. `_sendPattern` posts it to the processor. After an edit, set `steps` again: `setParam` sends the pattern, and React saves it.
- **Lights:** the processor posts the step that is playing to `_currentStep`, at most every 30 ms.
- **Loading a patch** holds all clocks (`holdClocks`) and starts them on one beat once every cable is in (`startClocks`).

### Keyboard and note sequencers

- `Note` is a `ConstantSourceNode` holding `noteSignal(note)`, and travels like any other signal: a module in between can change it. It **adds to** the oscillator's own tuning (v3.0, pages 34 and 36). New oscillators start at E4, so they play in tune.
- Old patches: no `pitchVersion` means `migratePitch` moves note-driven oscillators to E4 on load; no `signalVersion` means `migrateSignals` sets each LFO's `amount` and input knobs for the current scale; below 3, `migrateTriggers` gives gates a cable to `Gate` or `Trig`; below 4, `migrateClocks` moves clock cables to the output that sounds the same, and cuts off steps a `Sync` never let play; below 5, `migrateLfos` turns an LFO's `rate` in Hz into `speed` and `range`; below 7, `migrateTracking` turns KBT off where it used to do nothing; below 9, `migrateFreqMod` puts an `InvLevShift` in the cable of a filter's Freq knob that was below 0; below 10, `migrateTypeTwo` moves pitch and FM knobs to where they let through as much as they did on the old curve.
- `Gate` is a `ConstantSourceNode`, 0 or 1. A sequencer's gate stays up for 60 ms, EventSeq's for 20 ms.
- Computer keys: `ASDFGHJK` = white keys C–C, `WETYU` = black keys (see `KEY_NOTE_MAP`). Spacebar still triggers the global gate.
- **Every key goes through `engine.keys`** (`keyTracker.js`), never straight to a module: `down`, `up`, `pedal`, `bend`, `wheel`. The engine passes what the tracker reports to each Keyboard and to every module with a `hearKey` method, such as KeyboardPatch and NoteDetect (`onKey`). Those hear computer and piano keys at the pitch their Keyboard plays (`heardNote`). A key is a source and a note, so the same note from MIDI and the computer is two keys.
- MIDI notes are `exact`: `octave` does not move them. `off` comes after `up` while the pedal is down.
- **The patch's own portamento** (Porta in the top bar) is on `PolyEngine.portamento`, and works while one voice is asked for. `_toNote` slides `Note` and KBT. `legato` on a key says that another was still down. `bendRange` is how far the pitch wheel moves KBT without a Keyboard. Both are saved by `savedPlaying()`.
- The pitch wheel is a source of its own, added to `Note` and to KBT (`_updateBend`), so it never disturbs the note.

**`restNotes`** in a patch are the notes it was saved on (older patches have one `restNote`). `restOn` starts `Note`, `Vel` and KBT there without a gate, so a drone from a `.pch` file sounds as it did.

**Keyboard tracking (KBT)** on the master oscillators, `FilterD`, `FilterE`, `FilterF`, `LFOA` and `LFOB` needs no cable, as in the manual: `playNote` on a Keyboard calls `_trackKeyboard`, which sets one shared source (`_keyboardSignal`). Without a Keyboard module the keys set it directly. It feeds each module's pitch processor through a gain (`_trackingInput`) that the `kbt` knob sets; on `MasterOsc`, `OscC`, `SpectralOsc` and `FormantOsc` it is a button. The last note holds until that Keyboard is removed or the patch is cleared. Sequencers do not count as the keyboard. KBT starts on, so a `Note` cable into the same module counts the keys twice: turn one of them off.

### Coordinate system (important when changing layout)

- `moduleState.x/y` are **canvas-space** (the world inside the SVG `<g data-canvas>`, which is panned and zoomed by `view`, `{ x, y, zoom }`)
- `getPortPosition()` returns canvas-space
- `mousePos` from SVG events is **viewport/screen space** — pass it through `toCanvas(point, view)` (`canvasView.js`) to get canvas-space. A distance on screen is `zoom` times the distance on the canvas
- `moduleLayout.js` is the only source of positions: cables, hit areas, drop-snap and rendering all read it

### Module panels

`PANELS[type]` lists where each control sits. Coordinates are pixel measurements of the panel pictures in the reference manual: every panel is 255 wide and a multiple of 15 tall. The PDF stores those pictures upside down (`pdfimages -png`, then flip vertically).

- **Match the picture.** To move a control, measure it in the manual rather than adjusting by eye.
- **Extras go in the strip.** Ports and params the panel does not place are laid out automatically in a darker strip under it. That is where controls the original does not have live (`level` on oscillators, for example).
- **No dead controls.** Something the manual shows but the engine lacks is left as blank space until it works.
- **Knob arrows** appear under a hovered knob (manual v3.0, page 27). `stepKnob` decides how far a click goes. They are drawn through a portal into the topmost canvas layer, with a stand-in for the knob's hit area, so cables cannot get between the pointer and the arrows.
- **Sliders, presets, light**: `sliders` turn like knobs, `presets` are buttons that set several params at once, and `light` shows `peakLevel()` from the engine module. `rateLight` blinks with an LFO (`isHigh()`), and `units` lets a click on a display switch what it counts in. `meter` shows `reduction()`, how many dB a module turns the sound down.
- **Taper**: a param with `taper: "log"` turns by ratio (`knobPosition`, `knobValue`). New frequency knobs should have it.
- **Pitch displays** show `frequency` with coarse and fine applied; dragging or typing there sets `frequency`.
- **A slave's display** shows its whole ratio to the master: `partials`, `detune` and `fine` together (`shownValue`). The Partials arrows and typing go through `tuneTo`, which turns Detune and Fine to the ratio, as in the original. `partials` stays 1 except in older patches.
- **Sequencer and piano widgets** take their geometry from `panel.seq` / `panel.piano` and are rendered in `ModuleNode`.
- **Numbers** — a module's `num` is shown after its title and saved with the patch. Numbers run per printed title, so `Mixer3` and `Mixer8`, both titled Mixer, share them. A freed number is used again. The layout leaves room for two digits.
- **Saved patches** carry `layoutVersion`. Patches without it are from the 220-wide layout; `migratePosition` rescales them on load. Bump the version if module sizes change again.

### `setParam` cross-param handling

`AudioEngine.setParam` sets the `value` and (if present) writes the linked `AudioParam`, then runs module-specific branches for cross-param updates:

- `Chorus`: rate → `_lfo2.frequency`, depth → `_lfoGain2.gain`, mix → `_wet2.gain`
- `FilterC`/`FilterD`/`FilterE`: `_setTone` turns `resonance` (0 to 127) into the Q of each stage (`resonanceDb`) and sets what GC takes off (`gcGain`); FilterE rewires on slope change
- `FilterF`: resonance → `_setResonance`, slope → `_setSlope`
- `VocalFilter`: a new vowel → `_setVowels`, which swaps in new waveshapers
- `FilterBank`: each `band` → its gain, every other one upside down so that all bands together are flat
- `EqMid`: bandwidth → Q; `EqShelving`: `band` → filter type
- `bypass` on any module with `_bypass`: swaps the wet and dry gains
- `XFade`: inverse gain on the other channel
- `Fade1to2`/`Fade2to1`: one param drives two gains, both 0 at centre
- `LevMult`/`LevAdd`/`Constant`: `gain`/`offset` hold the knob position on the bipolar scale; `unipolar` changes how it is read (`unipolarValue`)
- `Switch4to1`/`Switch1to4`: `select` opens one of `_gates`
- Sequencers: every change → `_sendPattern`; `ClkGen`: `active` → the processor
- `Shaper`: regenerates `WaveShaperNode.curve` from shape+drive
- `Clip`: `sym` picks one of `_symGates`
- `Quantizer`: `bits` swaps in a new waveshaper (`_setBits`), because a curve can only be set once; 13 is Off
- `Diode`: `mode` sets the mix of the signal and its absolute value (`DIODE_MIX`)
- `InvLevShift`: `inv` and `range` set one gain and one bias
- `KeyQuant`: the note buttons → one bit each in `keys`; `NoteScaler`: `span` → gain; `ControlMixer`: `lin`, `inv` and level → one gain per input
- `SpectralOsc`: `partialsMode` picks the partials and the trim that goes with them, so the sum peaks at full level (`spectralPeak`)
- `FormantOsc`: vowel → formant filter freqs, timbre → interpolation
- Anything with `_baseFreq` (oscillators, slaves, drums, filters, LFOA): every change → `_retune`
- `OscSineBank`: per-partial tune/fine → the gain that sets its ratio to the master
- Waveform/filterType params: assign directly to `node.type`

When adding a module that needs sync between params, extend this method.

**Amounts that can be modulated** (`Clip`, `Overdrive`, `WaveWrapper`, `RingMod`): the knob sets a `ConstantSource` (`_amount`), the modulation input adds to its `offset`, and `_amountTo` turns the sum into whatever the DSP needs, held inside the knob's travel. The panel graph shows the knob alone.

## Gotchas worth knowing

- **SVG vs HTML tagName casing**: `e.target.tagName` is **lowercase** for SVG elements (`"circle"`, `"rect"`) but **UPPERCASE** for HTML inside `<foreignObject>` (`"INPUT"`, `"SELECT"`). The keyboard handler checks for the latter to avoid stealing keys from form inputs.
- **Oscillators always run**: every oscillator `.start()`s on creation; also in voices that play no key. Audibility is gated by amplifier envelopes, not oscillator on/off.
- **`removeModule` cleanup**: walks `_nodes` to disconnect and tells every worklet to stop (one that listens runs until then). A processor missing from `_nodes` leaks.
- **Jacks stop mouse events**: their hit areas lie over everything, so a `mouseup` there never bubbles to the window. Anything that follows the mouse must listen in the capture phase: use `trackDrag` (`PanelControls.jsx`).
- **e.preventDefault() on port mousedown**: required to prevent browser text selection from interfering with cable drags. The app root turns selection off for the same reason, with both `userSelect` and `WebkitUserSelect`: Safari only knows the prefixed one, and React does not add it. Playwright's WebKit accepts both, so it does not show the difference.

## Known limitations (for future work)

- **MIDI input** covers notes, velocities, the sustain pedal, pitch bend, the mod wheel and the clock. A MIDI clock goes out when its message reaches the page, so a busy page can make it uneven. No channel choice, and no controllers on knobs but the mod wheel, where a `.pch` file links it. Safari has no MIDI.
- **Zoom is not saved** — 25% to 300% in steps of 5% (`canvasView.js`), back at 100% on every visit.
- **Connection type checking is minimal** — any output can connect to any input that isn't already filled. Audio-into-modulation usually works but may sound surprising.
