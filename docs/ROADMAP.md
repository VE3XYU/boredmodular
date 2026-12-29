# Roadmap

**Goal: all 109 modules in the manual, with room to go further.** 61 exist. Each one covers everything the manual gives it: panel, controls, ranges and ports. The audio processing inside may be approximate.

**One day: open the original's `.pch` patch files** and play something that sounds approximately similar. Not scheduled, but it shapes what we build now.

## Going beyond the original

The manual is the least a module does, not the most. Its limits often came from the processing power of the time, such as a Delay of only 2.65 ms, and we don't have those limits. We can extend modules and add new ones, with these rules:

- **Keep the original inside.** Every manual control, port and range stays available, and some setting of the extras makes the module behave as the manual describes. An imported patch would use that setting.
- **Extend or add, don't replace.** Go past a range or add a control in the strip. If the result would be a different module, make it a new one, as with our long `Delay`.
- **Keep additions recognizable as ours**, listed under Coverage and not counted in the 109.
- **Agree on each extension with Matthew first.** This is room to grow, not a reason to add things unasked.

This is the only planning document. If it disagrees with something older in the git history, this file wins. Update it in the same PR as the work it describes.

## Next

1. **Signals between modules:** a design, before any code (see below).
2. **Everything that waits on that design:** Logic, most of Control Modifier, the LFO and Envelope groups.
3. **The rest:** the last of Audio Modifier and In/Out, and Vocoder.

One group, or a coherent part of one, per PR. Each PR has panels measured from the manual's pictures, tests, and an example patch.

Not decided: when to remove the side menu. It stays while the top toolbar settles.

## For Matthew to look into

The manual does not give these, so the values are our choice until Matthew has looked into them:

- **FilterBank sliders:** how far down a slider goes, and its curve. Ours run from full level to silence in a straight line. The width of the bands is ours too.
- **VocalFilter vowels:** the frequencies of A, E, I, O, U, Y, AA, AE and OE. We read them as the nine Swedish vowels, because the list follows the Swedish alphabet, and use the averages over 50 men in G. Fant, *Speech Sounds and Features* (1973). So O sounds as in "food" and AA as in "law". The table is `VOWELS` in `src/filterCurves.js`.
- **VocalFilter knobs:** how far Freq shifts the vowels (ours: an octave either way) and how sharp Res makes them.

## Coverage

| Group | Have | Missing |
|---|---|---|
| 1 In/Out | 2 of 10 | KeyboardPatch, MIDIGlobal, AudioIn, PolyAreaIn, 1 Output, 4 Outputs, NoteDetect, KeybSplit |
| 2 Oscillator | 16 of 16 | none |
| 3 LFO | 4 of 14 | LFOB, LFOSlvA, LFOSlvB, LFOSlvC, LFOSlvD, LFOSlvE, ClkRndGen, RndStepGen, RndPulsGen, PatternGen |
| 4 Envelope | 1 of 6 | AD-Env, Mod-Env, AHD-Env, Multi-Env, EnvFollower |
| 5 Filter | 10 of 11 | Vocoder |
| 6 Mixer | 13 of 13 | none |
| 7 Audio Modifier | 10 of 15 | Sample&Hold, Phaser, Compressor, Expander, Digitizer |
| 8 Control Modifier | 1 of 10 | Constant, Smooth, PortamentoB, NoteScaler, NoteQuant, KeyQuant, PartialGen, ControlMixer, NoteVelScal |
| 9 Logic | 0 of 10 | PosEdgeDelay, NegEdgeDelay, Pulse, LogicDelay, LogicInv, LogicProc, CompareLev, CompareAB, ClkDiv, ClkDivFix |
| 10 Sequencer | 4 of 4 | none |
| **Total** | **61 of 109** | **48** |

`LFO` counts as LFOC, `Output` as the 2-output version, `ShortDelay` as Delay. The app also has two modules of its own, not counted: `Envelope` and `Delay` (a long echo). It once had a `Filter` too; old patches open with FilterE in its place.

## Design needed: signals between modules

Notes, gates and clocks do not travel through cables as signals. The engine recognizes a direct cable from a note, gate or clock source and calls the target module itself. A module placed in between breaks that: a gate through OnOff does not trigger an envelope, and a note through LevAdd does not transpose.

The design has to settle:

- how a gate, clock or pitch passes through a module in between
- how a rising edge on a cable triggers something (envelope Gate and Retrig, LFOA Rst, ClkGen Reset)
- one unit for pitch and modulation. Cables carry raw Web Audio values today, so an LFO at a Pitch input shifts in Hz, not semitones
- master and slave links outside the oscillators: `Slv` on the LFOs and ClkGen, `Mst` on RandomGen and the slave LFOs

## Later: opening `.pch` files

Needs its own design. What we know it depends on:

- all the modules a patch uses, with their manual ports and controls
- the signal design above, since patches rely on gates and pitch passing through modules
- a table from the file's modules, ports and control values to ours, and a clear message for anything we can't load
- several voices at once, and probably morph groups. The app plays one voice today

The file format has not been researched yet.

## Gaps in modules we already have

Checked against the code on 2026-12-29. A gap is work to do, not a decision to differ.

**Controls and inputs that do nothing, or not what they should**

- `KBT` on MasterOsc, OscB, OscC, SpectralOsc and FormantOsc. It is missing from OscA, LFOA and FilterE. OscC and FormantOsc show a knob where the manual has a button.
- LFOA: the `Rst` input, the Phase knob and the Random waveform. `SlvOut` carries audio, not a slave rate.
- FilterC: `FreqMod` and `ResMod` reach only the LP output.
- ShortDelay: the dry signal is always mixed into `Out`, so no setting gives the manual's plain delay.
- FilterE: `FreqMod2` does nothing at 12 dB. At 24 dB each frequency input moves only one of the two filters, and `ResMod` only the first.
- ADSREnv: the Log curve sounds the same as Linear.

**Missing inputs, outputs and buttons**

- ADSREnv: `Env` output, `Amp` input, Invert. Our `Envelope` does the same job with less: retire it or give it a purpose.
- OscB: pulse-width input. FormantOsc: timbre input. LFO: rate input, `Slv`, Hi/Lo/Sub.
- ClkGen: `Reset` input and `Slv`. PortamentoA: `On` input. ShortDelay: fixed 2.65 ms output.
- Panner: separate L and R outputs. Mixer8: -6 dB button and level light. OscSineBank: a mute per partial.
- Bypass button on Chorus and FilterE. Presets on DrumSynth.
- Sequencers: `Snc`, `Link` (chains up to 128 steps), Loop, Clr; `Gclk`, Record and Stop/Go on the note sequencers; Rnd on CtrlSeq and NoteSeqB; Uni on CtrlSeq; Trigger/Gate mode on EventSeq; zoom on NoteSeqB.
- Keyboard: `Rel Vel`, and a real velocity instead of a fixed 0.8. Both need MIDI input.

**Ranges and behaviour**

- Frequency knobs on FilterC, FilterE and the oscillators turn in equal steps of Hz. The manual pictures 330 Hz near 12 o'clock, so they should turn by ratio, as on the newer filters (`taper: "log"`).
- OscB coarse is ±60 and SpectralOsc coarse is ±24; both should be ±64. SpectralOsc fine is ±100 cents and should be ±50.
- LFO and LFOA run from 0.05 to 40 Hz; the manual says 699 seconds per cycle to 392 Hz.
- Envelope times stop at 4 seconds (8 for release); the manual says 0.5 ms to 45 seconds.
- Mixer8 levels start at 0.5; the manual says 100 of 127.
- Noise switches between white and pink; the manual has a continuous knob. FormantOsc has a vowel selector where the manual has 127 timbres and Random.
- ClkGen sends `Sync` on every beat; the manual sends it only on start and reset.

**App**

- Renaming a module (manual v3.0, page 24), MIDI input, a favicon, and remembering zoom between visits.
- `examples/dx7-bell.json` uses `PitchMod` on OscB, which is now `Pitch1`, so its keyboard does not control the pitch.
- Not tested: Safari, Firefox, touch screens.

## Decided: we differ here on purpose

Do not file these as gaps. Opening `.pch` files may reopen some of them.

- Extra controls the manual lacks, such as `level` on oscillators, `frequency` in Hz, modulation depth knobs, feedback and mix on ShortDelay, and a curve per ADSREnv segment. They sit in the strip under the panel.
- Fine tuning is continuous, not 128 steps. Resonance is a Web Audio Q, not 0 to 127, except on FilterF.
- `Output` has no bus selector, because a browser has one output.
- No Mono button on LFOs for now, while the app plays one voice.
- Summed modulation is not limited to ±64 units, except at pitch inputs.
