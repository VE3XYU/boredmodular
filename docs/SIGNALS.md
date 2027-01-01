# Signals between modules

Status: approved by Matthew on 2026-12-29. All three steps are built. This file says how signals behave; `ROADMAP.md` says what is next.

## In plain words

Some cables used to be only for show. When you connected a keyboard's Gate to an envelope, the app noticed the pair and started the envelope itself; nothing travelled along the cable. With another module in the middle, the app no longer recognized the pair, so nothing happened.

Now every cable carries something real, like a wire. Each module looks only at what arrives at its own inputs. An envelope starts when its Gate input goes up, whatever sent it.

For that to work, all modules must agree on what the numbers mean, so everything uses the manual's scale of -64 to +64. That is why old patches need converting.

## Why

Before this work, notes, gates and clocks did not travel through cables. The engine recognized a direct cable from a known source and called the target module itself. Put a module in between and it broke: a gate through OnOff did not start an envelope, and a note through LevAdd did not transpose. Logic, Control Modifier, the LFOs and the envelopes all depend on that working, and so do imported `.pch` patches one day.

**Goal:** what a module does depends only on the signals at its inputs, never on which module sent them.

**Not part of this:** new modules, polyphony, MIDI input, bandwidth differences between red and blue cables, and gaps in a module that have nothing to do with signals.

**It has failed if** the site breaks between two PRs, rhythms are less steady than today, or a module needs to know what is on the other end of a cable.

## Approaches considered

| | How | Why or why not |
|---|---|---|
| **A. Real signals everywhere** (Matthew's choice, 2026-12-29) | Envelopes, clocks and sequencers run in the audio engine and watch their own inputs | Exact timing, and any signal can trigger anything. The most work |
| B. Real signals, the page triggers | A detector tells the page, which starts the envelope | Triggers arrive late by a varying amount, and delays add up along a chain |
| C. Forward the direct calls | Each module in between passes notes and gates on | Forwarding code in every module, and an LFO still could not start an envelope |

Matthew also decided that old patches may sound slightly different. They convert to the nearest setting when opened.

## The rules

Page numbers are from the manual, v3.0.

### One scale

- **1.0 in the engine is 64 units.** Audio, LFOs and the shaping modules' graphs already work this way.
- **Notes:** `(MIDI note - 64) / 64`. E4 is 0 (p. 28).
- **Gates and clocks:** 0 or 1. **Velocity and envelopes:** 0 to 1.
- **LFO, LFOA, RandomGen:** -1 to 1. `Amt` in the strip becomes 0 to 1 and starts at 1, which is what the manual's module does.
- **CtrlSeq:** a slider at 64 sends 1.

### What a modulation input does with it

With the input's knob fully up, a signal of 1 (64 units) does this:

| Input | Effect |
|---|---|
| Pitch, and an LFO's rate | 64 semitones |
| Filter frequency | 64 semitones |
| FM | the Hz set by FM Depth, equal up and down (p. 35) |
| Pulse width | the whole travel, 1% to 99% (p. 34) |
| Other knobs (resonance, fade, pan, delay time) | the whole travel of that knob, by analogy with pulse width |

The manual gives no figure for the last row, so that is our call.

**Limits** (p. 36): pitch modulation adds up to at most ±64 semitones, filter frequency to ±128. Keyboard tracking counts towards both.

### Triggers

- Above 0 is high. 0 or below is low (p. 30).
- Going from low to high is a rising edge. Any signal can make one, so an LFO or an oscillator can clock a sequencer.
- **Gate** on an envelope: a rising edge starts it, a falling edge releases it, at any stage. A restart continues from the current level (p. 129).
- **Retrig** restarts an envelope only while its gate is high (p. 130).
- **Trig** on AHD-Env, and on AD-Env in Trig mode, needs only the rising edge. The envelope then runs to its end.
- **Amp** on an envelope multiplies its level. With no cable the level is full, not 0.
- **Clk** on a sequencer: one step per rising edge.
- **Rst** on a sequencer: takes effect at the next clock (p. 180). If both rise on the same sample, that clock plays step 1.
- **Rst** on an LFO and **Reset** on ClkGen act at once. ClkGen then sends `Sync`.

- **Clock dividers** send their first pulse on the first clock after a start or a reset, and then every Nth, so divided clocks stay together with the beat. A pulse is high for half its period. The manual is unclear about the first pulse and silent about the length, so both are our call.
- **LogicInv, CompareAB, and CompareLev at 0 or below** are high with nothing patched in, because no signal is 0.

### Grey cables

- `Slv` carries the master's pitch on the note scale, after all its pitch modulation. So an LFO on the master moves its slaves too. FM does not travel to them.
- A slave oscillator plays the pitch it receives. A slave LFO runs five octaves below it. An LFO's `Slv` sends its rate raised by five octaves, so a slave oscillator tracks it five octaves up (p. 118).
- ClkGen's `Slv`: 1 BPM is 1 Hz on a slave LFO set to 1:1 (p. 125).
- Any other signal at the `Mst` of a slave LFO is a rate in Hz, not a note: 3.06 Hz a unit at 1:1, held to 128 units. 0 stands still, and below 0 it runs backwards. Slave oscillators do not take one yet.
- With no cable at `Mst`, a slave LFO runs at its own rate, 0.64 Hz at 1:1.
- With no cable at `Mst`, a slave oscillator rests at E4, which is what no signal means on this scale, with its own tuning on top.
- `Slv` only fits `Mst`. Today `Slv` also fits audio inputs, where OscA, OscB and OscC send their sound; old patches that use it move to `Out`.

## How it is built

### Pitch processor

One new audio processor turns pitch into Hz. Every oscillator, slave and dynamic filter gets one, except VocalFilter, whose four formants shift together through Web Audio's `detune`.

- **In:** the sum of its pitch inputs (after their knobs), and the keyboard note times the KBT amount.
- **Set by the knobs:** base frequency with coarse and fine, and the limit (64 or 128).
- **Out:** the frequency in Hz, which drives the existing oscillator or filter, and the pitch for `Slv`.

FM stays a separate Hz signal added after it, so its depth does not grow with the note. That is why the oscillators do not use `detune`.

### Envelopes, drums, clock and sequencers

Each becomes a processor that reads its own trigger inputs, sample by sample.

- **Envelope processor:** sends the envelope level. That level drives the gain the audio passes through, and leaves at `Env`. The same processor serves the whole Envelope group, except EnvFollower.
- **PercOsc and DrumSynth:** start on a rising edge at `Trig`.
- **Clock processor:** counts samples instead of using page timers, so tempo no longer depends on how busy the page is. Loading a patch starts all its clocks on one beat.
- **Sequencer processor:** one for all four. The page sends it pattern edits. It reports the step that is playing, for the lights. If a gate is still high when the next one starts, it goes low for one sample first. Saved patterns keep their format.

The keyboard still starts on the page, because key presses do. The space bar still opens every envelope and drum: the page sends them a gate alongside their own. Each of the two starts them when it rises, and an envelope closes when both are down. A second key pressed while the first is held drops the Keyboard's gate for 5 ms, so that every key starts its note.

Trigger inputs mix stereo down to one channel. Mute silences a real signal, so it also stops gates and notes; the exceptions for mute in today's code go away. Grey cables ignore mute, as now.

### Loops

Web Audio silences any loop of cables that has no delay in it. Loops are normal with clocks and logic, such as a sequencer output resetting its own clock.

When cables form a loop without a delay, the engine puts a short one on the cable that closes it: 128 samples, about 3 ms. It is removed when the loop is broken. That cable also clips at the headroom (256 units, a level of 4), as the original does, so feedback that gains level each time round cannot run away. Audio loops, which are silent today, start to work as well.

### What goes away

The lists of pitch targets, gate targets, slave targets and clock subscribers, their branches in `connect()` and `disconnect()`, and the page timers that release envelopes.

## Opening old patches

A new `signalVersion` in saved patches marks the new scale. Older patches convert once, when opened:

| Old setting | Becomes |
|---|---|
| LFO `Amt` and the knob on the input it feeds | together, the same amount of modulation on the new scale. Where the target has no knob, `Amt` keeps its value, up to 1 |
| Swing in Hz at a pitch or filter input | semitones: the same distance from lowest to highest, centred on the knob, but at most twice as far up as before |
| A note cable into a filter's frequency input | the filter knob moves to E4, so it still lands on the note |
| `Sync` into a sequencer's `Rst` | the sequence stops after 4 steps (or sooner, if it was shorter). `Sync` came once a beat, so a sequence only ever played 4 steps. If the reset came from another ClkGen, the count follows the two tempos |
| `Clk24` or `Sync` into a sequencer's `Clk` | the cable moves to `Clk4`. The old engine stepped 4 times a beat whichever output was used |
| `Clk24` or `Clk4` into a sequencer's `Rst` | the cable moves to `Sync`, which is what the old engine did, and the steps are cut off as above |
| A gate that started an envelope or drum from a jack other than `Gate` or `Trig` | a cable to that jack is added. Next to a sound at `In`, the gate moves instead |
| Anything but a ClkGen into a sequencer's `Clk` or `Rst` | it did nothing. If a ClkGen feeds the same jack the cable goes, so that it does not disturb the clock. Otherwise it stays, and now works |
| Other note, gate, `Slv` and clock cables | unchanged |

Two rare things are not converted: `Sync` used as a beat for a drum or an envelope, which now only plays when the clock starts, and two clocks in one `Clk`, which used to step the sequencer once each and now merge when they pulse together.

What will differ: the shape of wide sweeps, because equal semitones up and down are not equal Hz. Modulation beyond the manual's limits is held at the limit.

Several cables can share one knob. If a note is among them, the knob stays where the note needs it and the LFO's `Amt` is turned down instead. Otherwise the strongest source sets the knob and the other LFOs are turned down to match. One LFO cannot always suit every place it feeds; then it comes out too weak somewhere, never too strong. The exception is a source without an `Amt`, such as velocity: nothing can turn it down, so next to a strong LFO it can become audible.

The two demos and the example patches are converted in the repo and then retuned by comparing old and new recordings. Matthew's own copy of `sync-sweep.json` has uncommitted changes, so it is not overwritten.

## Order of work

One PR each. The site works after every one.

1. **Pitch and scale.** The scale, the pitch processor, grey cables, loops, conversion of old patches, retuned demos. Afterwards a note through LevAdd transposes, and an LFO on a master moves its slaves.
2. **Triggers.** Envelopes, PercOsc and DrumSynth watch their own inputs. Afterwards a gate through OnOff works, and an LFO can start an envelope. Gates are already real signals, so this does not have to wait for step 3.
3. **Clock and sequencers.** Processors for both, ClkGen's `Reset` input, and `Sync` only on start and reset. The last direct calls are removed.

After that the module groups can begin. LFOA's `Rst`, phase and slave rate came with the LFO group, where one processor (`lfo-processor.js`) serves every LFO.

**KBT on the oscillators and FilterE** came later, in its own PR. Older patches have it saved as on, although it did nothing, and it would add to the note cable they already use. So `migrateTracking` turns it off in them.

## Checking it

- **Processors:** tested on their own, sample by sample, as the filters are now: edges, the ±64 and ±128 limits, retrigger from the current level, reset at the next clock.
- **Through a module in between:** a note through LevAdd, a gate through OnOff and a clock through a switch, each compared with a direct cable.
- **Old patches:** every demo and example opens, and pitches and modulation ranges are compared before and after.
- **In the browser, with the sound off:** timing over a long run, a loop, and processor load for the largest demo. Many more processors will run than today and the cost is not measured yet, so step 1 measures it before it merges.
- **An example patch** in each PR.

## Decided: our own `Envelope` module goes

It has no Gate input; it starts only because the engine makes the call. Under these rules nothing but the space bar could start it. Step 2 retired it, as we did with `Filter`. Old patches open with ADSREnv in its place, with the same settings, and a gate that went to `In` moves to `Gate`. If the gate was all that went to `In`, it stays there as well, because then it was the sound or signal being shaped. No demo or example uses it.
