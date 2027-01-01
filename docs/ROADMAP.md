# Roadmap

**Goal: all 109 modules in the manual, with room to go further.** 108 exist. Each one covers everything the manual gives it: panel, controls, ranges and ports. The audio processing inside may be approximate.

**It also opens the original's `.pch` patch files** and plays something that sounds approximately similar. What still differs is under "Opening `.pch` files".

## Going beyond the original

The manual is the least a module does, not the most. Its limits often came from the processing power of the time, such as a Delay of only 2.65 ms, and we don't have those limits. We can extend modules and add new ones, with these rules:

- **Keep the original inside.** Every manual control, port and range stays available, and some setting of the extras makes the module behave as the manual describes. An imported patch uses that setting.
- **Extend or add, don't replace.** Go past a range or add a control in the strip. If the result would be a different module, make it a new one, as with our long `Delay`.
- **Keep additions recognizable as ours**, listed under Coverage and not counted in the 109.
- **Agree on each extension with Matthew first.** This is room to grow, not a reason to add things unasked.

This is the only planning document; `SIGNALS.md` describes how signals work. If it disagrees with something older in the git history, this file wins. Update it in the same PR as the work it describes.

## Next

**Opening `.pch` files:** what Matthew's own patches need, then the gaps that patches use most (see below). The common area comes later.

**Put off:** Vocoder, the last module.

One group, or a coherent part of one, per PR. Each PR has panels measured from the manual's pictures, tests, and an example patch.

The side panel goes one day. Its list of modules is gone, since the toolbar and the right-click menu have them all. Not decided: where the scope and the buttons move to.

## For Matthew to look into

The manual does not give these, so the values are our choice until Matthew has looked into them:

- **FilterBank sliders:** how far down a slider goes, and its curve. Ours run from full level to silence in a straight line. The width of the bands is ours too.
- **VocalFilter vowels:** the frequencies of A, E, I, O, U, Y, AA, AE and OE. We read them as the nine Swedish vowels, because the list follows the Swedish alphabet, and use the averages over 50 men in G. Fant, *Speech Sounds and Features* (1973). So O sounds as in "food" and AA as in "law". The table is `VOWELS` in `src/filterCurves.js`.
- **VocalFilter knobs:** how far Freq shifts the vowels (ours: an octave either way) and how sharp Res makes them.
- **Smooth and the portamentos:** the curve, and what "time" measures. Ours slow down towards the new value and are 99% there after the set time. The knobs turn by ratio.
- **PatternGen:** the original's 16384 patterns are not published, so ours are our own. The same number always gives the same pattern. A signal at the blue input moves the pattern number by its units, on into the next bank.
- **RndPulsGen:** the pace. Ours goes from about one pulse in 4 seconds to 60 a second. It sends 0 and 1, because the picture has a yellow jack, although the text says bipolar.
- **Colored random** (ClkRndGen, RndStepGen): how close neighbours stay. Ours move by at most 32 units.
- **ClkGen into a slave LFO:** the manual says 1 BPM is 1 Hz at 1:1, and we follow it. It gives fast LFOs: 120 BPM is 120 Hz, and 3 Hz at the lowest ratio. It may be a slip for one cycle a beat.
- **An ordinary signal at a slave LFO's `Mst`:** it counts in Hz, 0 stands still and below 0 runs backwards, as R. Hordijk's softsync workshop describes. How many Hz a unit is, we worked out: he says `Slv` sends 0 to 128 units, and the highest pitch is G9, so a unit is 98 Hz, or 3.06 Hz on a slave LFO at 1:1. A pitch follower in J. Clark's book (figure 8.16) points to about 77 instead of 98. The random generators ignore the sign.
- **KeyQuant with no note selected:** ours passes the signal on, scaled by Range but not quantized.
- **Time inputs on Mod-Env and AHD-Env:** how far they reach. Ours take a time through its whole range, 0.5 ms to 45 s, for a full signal with the knob fully up.
- **Invert on ADSR-Env and Mod-Env:** ours flips the sound as well as `Env`, because the picture shows one line feeding both. So an inverted envelope is loud at rest.
- **Multi-Env:** ours skips to the stage after the sustain level when the gate drops early, as the Wizoo guide (page 70) says of gated envelopes. With no sustain level it plays to the end.
- **EnvFollower:** what its times measure. Ours is 99% there after the set time.
- **Expander's times:** the text says Attack is the time to turn a sound down. Ours opens in the Attack time and closes in the Release time, as studio units do. The Wizoo guide says it works like them, and the other way would dull every drum hit at the starting settings.
- **Compressor's limiter:** ours goes from -12 to 11 dB and Off. The text says -30, but the picture has 0 dB at 12 o'clock. It acts at once, whatever Attack says.
- **Compressor and Expander in stereo:** the louder side sets the gain of both. The manual says the meter shows the sum of the two.
- **Phaser:** its LFO is a sine, and full Depth sweeps the whole range of Center Freq. Spread puts up to about 1.1 octaves between notches; at 12 o'clock it is as pictured. How sharp the notches are and how strong the feedback gets are ours too.
- **Release velocity:** keys that do not measure it, such as the computer's, give 64 of 127, which is MIDI's stand-in.
- **Bend:** starts at 2 semitones. The manual gives the range, 0 to 24, and pictures 1. In a patch without a Keyboard the pitch wheel moves KBT by 2 semitones too.
- **KeybSplit:** Lower and Upper start at C-1 and G9, so a new one passes every note. The picture has E4 for both. The limits always apply, so a note bent past one of them ends.
- **KeyboardPatch:** letting go of the newest key while others are down leaves the note where it is. The pitch wheel does not move it.
- **MIDIGlobal:** its settings are synth-wide in the original; ours are in the strip and saved with the patch. While a MIDI device is stopped but still sends its clock, `Clock` goes on and `Sync` waits. With several devices, the first to send a clock leads until another one starts.
- **PartialGen:** a signal of 0 or 1 partial leaves the pitch alone, 2 is the second harmonic, and -2 is half the pitch.
- **Which voice plays a key:** the manual says that the newest note replaces the first, and that the lowest one stays. Ours: a free voice is the one that has been free longest, and a note that lost its voice does not come back.
- **LFOs without Mono:** in all voices but the first they start at a random point, so that voices do not run together.
- **Saved notes of a `.pch` file:** with several voices we drop the first, because it repeats another in the public patches.

## Coverage

| Group | Have | Missing |
|---|---|---|
| 1 In/Out | 10 of 10 | none |
| 2 Oscillator | 16 of 16 | none |
| 3 LFO | 14 of 14 | none |
| 4 Envelope | 6 of 6 | none |
| 5 Filter | 10 of 11 | Vocoder |
| 6 Mixer | 13 of 13 | none |
| 7 Audio Modifier | 15 of 15 | none |
| 8 Control Modifier | 10 of 10 | none |
| 9 Logic | 10 of 10 | none |
| 10 Sequencer | 4 of 4 | none |
| **Total** | **108 of 109** | **1** |

`LFO` counts as LFOC, `Output` as the 2-output version, `ShortDelay` as Delay. The app also has a module of its own, not counted: `Delay` (a long echo). It once had a `Filter` and an `Envelope` too; old patches open with FilterE and ADSREnv in their place.

## Signals between modules

The design is in `SIGNALS.md`, approved on 2026-12-29. Built in three PRs:

- [x] Pitch and scale
- [x] Triggers
- [x] Clock and sequencers

## Opening `.pch` files

- [x] Keyboard tracking, which patches use instead of a note cable
- [x] The reader, a table for all 108 modules, and a message that says what differs
- [ ] What Matthew's own patches need, in this order:
  - [x] The filters' Freq modulation knobs up to x2
  - [x] The mod wheel, and the morph groups it moves, each with a knob in the top bar
  - [x] Pitch and FM knobs follow the curve in the manual's graph, so a vibrato is as deep as it was set
  - [x] SpectralOsc peaks at full level, like the other oscillators, wherever its shape stands
  - [ ] Bypass on StereoChorus
  - [x] An ordinary signal into a slave LFO's `Mst`
  - [ ] The patch's own portamento, and the pitch wheel's range without a Keyboard
- [ ] The gaps patches use most, below. Each PR also updates `src/pchModules.js`
- [x] Several voices at once: a copy of the patch for each, with the number in the top bar, and Mono on the LFOs
- [x] Get current notes (manual, page 67): saving a patch keeps the last note of each voice, so that a drone opens on them. No button: the original did it on its own when a patch was stored in the synth
- [ ] The common area: a bar across the canvas, with modules under it that exist once and hear all voices through PolyAreaIn. Until then a patch that uses it plays one voice

Not planned yet: putting knobs into morph groups here, the coloured sector that shows a range on its knob, morph groups moved by the keys (velocity or note), links to the front panel's knobs and to other MIDI controllers, key and velocity ranges, and saving `.pch` files.

How many of 719 public patches meet each gap (counted on 2026-12-30):

| Patches | Gap |
|---|---|
| 304 | Pan has one stereo output where the original has L and R. Exact when it goes straight into both sides of Output |
| 300 | A signal at `AM` (OscSlvA, OscSlvE, OscC, OscSineBank) and `Amp` (PercOsc) adds to the level. The original most likely multiplies, since patches shape partials with envelopes there |
| 210 | Noise is white or pink, with nothing between |
| 30 | A common area under more than one voice |
| 132 | Morph groups: the reader takes them over, but the ones moved by the keys only follow their knob |
| 88 | StereoChorus: Detune and Amount are only roughly the same |
| 85 | Sequencers: `Link` and `Snc` outputs, more than 16 steps, Gate mode |
| 55 | One cable in Output plays on both sides |
| 38 | Grey `Slv` outputs patched into ordinary jacks, and ordinary signals into the `Mst` of a slave oscillator (slave LFOs take them) |
| 33 | ShortDelay always mixes in the dry sound; its fixed output |
| 18 | Vocoder |
| 15 | X-Fade has no knob for its modulation |
| 11 | Bypass on StereoChorus and FilterE |

Rarer ones: FormantOsc has 5 vowels instead of 127 timbres and no timbre input, PatternGen has patterns of its own, PercOsc's decay times are our estimate, OscSineBank's partials reach 5 octaves, and OscB has no pulse width.

**FilterE may still break down:** noise on its Freq input at high resonance can make it unstable, and then the patch falls silent or overloads until it is loaded again. It happened in 1 of 81 of those patches, and in none since the resonance was corrected. The browser's own filter is the cause, so the cure is a filter of ours. FilterD and FilterC use the same kind.

**For Matthew to decide:** the manual calls mixer knobs linear, so 12 o'clock is half the level, and that is what we use. I. Doornekamp's measurements of the original, in J. Clark's book (table 6.1), give 0.07 there and 0.41 at 100. If those are right, sounds that patches mix in quietly are too loud here. `mixLevel` in `src/pchModules.js` is the one place to change for imports.

## Gaps in modules we already have

Checked against the code on 2026-12-29. A gap is work to do, not a decision to differ.

**Controls and inputs that do nothing, or not what they should**

- ShortDelay: the dry signal is always mixed into `Out`, so no setting gives the manual's plain delay.

**Missing inputs, outputs and buttons**

- OscB: pulse-width input. FormantOsc: timbre input.
- ShortDelay: fixed 2.65 ms output.
- Panner: separate L and R outputs. Mixer8: -6 dB button and level light. OscSineBank: a mute per partial.
- Bypass button on Chorus and FilterE. Presets on DrumSynth.
- Sequencers: `Snc`, `Link` (chains up to 128 steps), Loop, Clr; `Gclk`, Record and Stop/Go on the note sequencers; Rnd on CtrlSeq and NoteSeqB; Uni on CtrlSeq; Trigger/Gate mode on EventSeq; zoom on NoteSeqB.

**Ranges and behaviour**

- Frequency knobs on FilterC, FilterE and the oscillators turn in equal steps of Hz. The manual pictures 330 Hz near 12 o'clock, so they should turn by ratio, as on the newer filters (`taper: "log"`).
- OscB coarse is ±60 and SpectralOsc coarse is ±24; both should be ±64. SpectralOsc fine is ±100 cents and should be ±50.
- Mixer8 levels start at 0.5; the manual says 100 of 127.
- Noise switches between white and pink; the manual has a continuous knob. FormantOsc has a vowel selector where the manual has 127 timbres and Random.

**App**

- Renaming a module (manual v3.0, page 24), a favicon, and remembering zoom between visits.
- `examples/dx7-bell.json` uses `PitchMod` on OscB, which is now `Pitch1`, so its keyboard does not control the pitch.
- Not tested: Safari, Firefox, touch screens.

## Decided: we differ here on purpose

Do not file these as gaps.

- Extra controls the manual lacks, such as `level` on oscillators, `frequency` in Hz, modulation depth knobs, feedback and mix on ShortDelay, and a curve per ADSREnv segment. They sit in the strip under the panel.
- Fine tuning is continuous, not 128 steps. Resonance on FilterC, FilterD and FilterE goes to a peak of 18 dB, shared between the stages at 24 dB, and GC takes off half of it. The manual gives no figures; these come from the curves an editor for the original draws.
- Buses 1 and 3 both play on the left and 2 and 4 on the right, because a browser has two speakers. One cable alone in `Output` plays on both sides, except on CVA.
- CVA works without voice areas: whatever is sent there comes out of every PolyAreaIn, and nowhere if there is none.
- The original allows one AudioIn and one PolyAreaIn. Here there is no limit. All AudioIns share one input, the browser's default, and the On button in the strip is off whenever a patch opens.
- A patch gets as many voices as fit in 200 copies of modules (`MODULE_COPIES` in `src/PolyEngine.js`). The original counts the load of its processors, which a browser does not tell.
- Summed modulation is limited only at pitch inputs and filter frequencies.
