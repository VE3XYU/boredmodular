---
title: "Module coverage: the modules still missing from the manual"
type: feat
status: active
date: 2026-12-26
origin: docs/plans/2026-05-04-001-feat-module-completeness-playbook-plan.md
---

# Module coverage

The manual describes 109 modules (`sourcemats/BORED_MODULAR_DESIGN.md`, "Module Count Summary"). Before this plan the app had 39 of them, plus three of its own with no exact counterpart: `Envelope`, `Filter` and `Delay`. This is the "coverage closure" task the completeness plan deferred.

| Group | Have | Missing |
|---|---|---|
| 1 In/Out | 2 of 10 | KeyboardPatch, MIDIGlobal, AudioIn, PolyAreaIn, 1 Output, 4 Outputs, NoteDetect, KeybSplit |
| 2 Oscillator | 16 of 16 | none |
| 3 LFO | 4 of 14 | LFOB, LFOSlvA, LFOSlvB, LFOSlvC, LFOSlvD, LFOSlvE, ClkRndGen, RndStepGen, RndPulsGen, PatternGen |
| 4 Envelope | 1 of 6 | AD-Env, Mod-Env, AHD-Env, Multi-Env, EnvFollower |
| 5 Filter | 2 of 11 | FilterA, FilterB, FilterD, FilterF, VocalFilter, Vocoder, FilterBank, EqMid, EqShelving |
| 6 Mixer | 13 of 13 | none (seven added in Unit 1) |
| 7 Audio Modifier | 3 of 15 | Clip, Overdrive, WaveWrapper, Quantizer, Sample&Hold, Diode, Phaser, InvLevShift, Compressor, Expander, RingMod, Digitizer |
| 8 Control Modifier | 1 of 10 | Constant, Smooth, PortamentoB, NoteScaler, NoteQuant, KeyQuant, PartialGen, ControlMixer, NoteVelScal |
| 9 Logic | 0 of 10 | PosEdgeDelay, NegEdgeDelay, Pulse, LogicDelay, LogicInv, LogicProc, CompareLev, CompareAB, ClkDiv, ClkDivFix |
| 10 Sequencer | 4 of 4 | none |
| **Total** | **46 of 109** | **63** |

`LFO` counts as LFOC, its audited match. `Output` counts as the 2-output version, `ShortDelay` as Delay.

## Units

One group, or a coherent part of one, per PR. Each ships panels measured from the manual's pictures, tests, and an example patch.

- [x] **Unit 1: Mixer group.** 1to2Fade, 2to1Fade, LevMult, LevAdd, OnOff, 4-1Switch, 1-4Switch.
- [ ] **Unit 2: Audio Modifier shapers.** Clip, Overdrive, WaveWrapper, Quantizer, Diode, InvLevShift, RingMod.
- [ ] **Unit 3: Filters and EQ.** FilterA, FilterB, FilterD, FilterF, EqMid, EqShelving, FilterBank, VocalFilter.
- [ ] **Later units** depend on the question below: Logic, LFO, Envelope, Control Modifier, the rest of Audio Modifier and In/Out, Vocoder.

## Open question: signals between modules

Notes, gates and clocks do not travel through cables as signals today. The engine recognizes a direct cable from a note or clock source and calls the target module itself. A module placed in between breaks that: a gate through OnOff does not trigger an envelope, and a Note through LevAdd does not transpose. The Logic group and most of Control Modifier are modules that sit in between, so they need gates and pitch carried as real signals first. Settle that design before those units.
