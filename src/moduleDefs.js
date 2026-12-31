// ─── Module Definitions (UI metadata) ───────────────────────────────────────
// Where each control sits on the module is in modulePanels.js.

const MODULE_DEFS = {
  // ── Oscillators ──
  OscA: {
    label: "OscA",
    category: "oscillator",
    color: "#c22",
    inputs: ["Sync"],
    outputs: ["Out", "Slv"],
    modInputs: ["Pitch1", "Pitch2", "FmMod", "PWMod"],
    description: "Master oscillator - Full-featured with FM, PW, sync",
  },
  OscB: {
    label: "OscB",
    category: "oscillator",
    color: "#c33",
    inputs: [],
    outputs: ["Out", "Slv"],
    modInputs: ["Pitch1", "Pitch2", "FmMod"],
    description: "Oscillator B - Classic analog waveforms with FM",
  },
  OscC: {
    label: "OscC",
    category: "oscillator",
    color: "#c55",
    inputs: [],
    outputs: ["Out", "Slv"],
    modInputs: ["PitchMod", "FMA", "AM"],
    description: "Oscillator C - Sine with AM and FMA",
  },
  Noise: {
    label: "Noise",
    category: "oscillator",
    color: "#888",
    inputs: [],
    outputs: ["Out"],
    modInputs: [],
    description: "White/Pink noise generator",
  },
  DrumSynth: {
    label: "Drum",
    category: "oscillator",
    color: "#c66",
    inputs: [],
    outputs: ["Out"],
    modInputs: ["Trig", "VelMod", "PitchMod"],
    description: "Drum synth - Dual osc, multimode noise filter, bend",
  },
  FormantOsc: {
    label: "Formant",
    category: "oscillator",
    color: "#c55",
    inputs: [],
    outputs: ["Out", "Slv"],
    modInputs: ["Pitch1", "Pitch2"],
    description: "Formant oscillator - Vowel synthesis with slave output",
  },
  MasterOsc: {
    label: "MstOsc",
    category: "oscillator",
    color: "#d44",
    inputs: [],
    outputs: ["Slv"],
    modInputs: ["Pitch1", "Pitch2"],
    description: "Master oscillator - Pitch controller for slaves",
  },
  OscSlvA: {
    label: "SlvA",
    category: "oscillator",
    color: "#b33",
    inputs: ["Mst", "Sync"],
    outputs: ["Out"],
    modInputs: ["FMA", "AM"],
    description: "Slave osc A - 4 waveforms, sync, FM & AM",
  },
  OscSlvB: {
    label: "SlvB",
    category: "oscillator",
    color: "#b44",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: ["PwMod"],
    description: "Slave osc B - Square/Pulse with PW",
  },
  OscSlvC: {
    label: "SlvC",
    category: "oscillator",
    color: "#b55",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: ["FMA"],
    description: "Slave osc C - Sawtooth",
  },
  OscSlvD: {
    label: "SlvD",
    category: "oscillator",
    color: "#b66",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: ["FMA"],
    description: "Slave osc D - Triangle",
  },
  OscSlvE: {
    label: "SlvE",
    category: "oscillator",
    color: "#b77",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: ["FMA", "AM"],
    description: "Slave osc E - Sine, FM & AM",
  },
  OscSlvFM: {
    label: "SlvFM",
    category: "oscillator",
    color: "#b88",
    inputs: ["Mst", "Sync"],
    outputs: ["Out"],
    modInputs: ["FMB"],
    description: "Slave FM osc - Sine, FM-optimized, sync",
  },
  OscSineBank: {
    label: "SinBnk",
    category: "oscillator",
    color: "#c44",
    inputs: ["Mst", "Sync", "MixIn"],
    outputs: ["Out"],
    modInputs: ["AM1", "AM2", "AM3", "AM4", "AM5", "AM6"],
    description: "6-oscillator sine bank with sync and mix-in",
  },
  SpectralOsc: {
    label: "Spectral",
    category: "oscillator",
    color: "#c66",
    inputs: [],
    outputs: ["Out", "Slv"],
    modInputs: ["Pitch1", "Pitch2", "FMA", "ShapeMod"],
    description: "Spectral oscillator - Additive partial stack",
  },
  PercOsc: {
    label: "PercOsc",
    category: "oscillator",
    color: "#c77",
    inputs: [],
    outputs: ["Out"],
    modInputs: ["Trig", "Amp", "PitchMod"],
    description: "Percussive oscillator - Click and punch",
  },
  // ── Filters ──
  FilterA: {
    label: "FiltA",
    category: "filter",
    color: "#2a7",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Static lowpass, 6 dB per octave",
  },
  FilterB: {
    label: "FiltB",
    category: "filter",
    color: "#2a7",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Static highpass, 6 dB per octave",
  },
  FilterC: {
    label: "FiltC",
    category: "filter",
    color: "#2b8",
    inputs: ["In"],
    outputs: ["LP", "BP", "HP"],
    modInputs: ["FreqMod", "ResMod"],
    description: "Static 3-output multimode filter",
  },
  FilterD: {
    label: "FiltD",
    category: "filter",
    color: "#2b9",
    inputs: ["In"],
    outputs: ["HP", "BP", "LP"],
    modInputs: ["FreqMod"],
    description: "Dynamic 3-output multimode filter",
  },
  FilterE: {
    label: "FiltE",
    category: "filter",
    color: "#2c9",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["FreqMod1", "FreqMod2", "ResMod"],
    description: "Dynamic filter with slope select",
  },
  FilterF: {
    label: "FiltF",
    category: "filter",
    color: "#2ca",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["FreqMod1", "FreqMod2"],
    description: "Classic analog lowpass, 12, 18 or 24 dB",
  },
  VocalFilter: {
    label: "Vocal",
    category: "filter",
    color: "#3ab",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["FreqMod", "VowelMod"],
    description: "Turns one vowel into another",
  },
  FilterBank: {
    label: "FBank",
    category: "filter",
    color: "#3a9",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "14 fixed bands, each with its own level",
  },
  EqMid: {
    label: "EqMid",
    category: "filter",
    color: "#3a8",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Equalizer: lifts or cuts a band",
  },
  EqShelving: {
    label: "EqShlv",
    category: "filter",
    color: "#3a8",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Equalizer: lifts or cuts the treble or bass",
  },
  // ── Modulators ──
  ADSREnv: {
    label: "ADSR",
    category: "modulator",
    color: "#c90",
    inputs: ["In"],
    outputs: ["Out", "Env"],
    modInputs: ["Gate", "Retrig", "Amp"],
    description: "Attack, decay, sustain, release",
  },
  ADEnv: {
    label: "AD-Env",
    category: "modulator",
    color: "#c90",
    inputs: ["In"],
    outputs: ["Out", "Env"],
    modInputs: ["Trig", "Amp"],
    description: "Attack and decay, from a gate or a trigger",
  },
  ModEnv: {
    label: "Mod-Env",
    category: "modulator",
    color: "#c90",
    inputs: ["In"],
    outputs: ["Out", "Env"],
    modInputs: ["Gate", "Retrig", "Amp", "AttackMod", "DecayMod", "SustainMod", "ReleaseMod"],
    description: "ADSR with an input for each stage",
  },
  AHDEnv: {
    label: "AHD-Env",
    category: "modulator",
    color: "#c90",
    inputs: ["In"],
    outputs: ["Out", "Env"],
    modInputs: ["Trig", "Amp", "AttackMod", "HoldMod", "DecayMod"],
    description: "Attack, hold, decay, each with an input",
  },
  MultiEnv: {
    label: "Multi-Env",
    category: "modulator",
    color: "#c90",
    inputs: ["In"],
    outputs: ["Out", "Env"],
    modInputs: ["Gate", "Amp"],
    description: "Four levels and five times",
  },
  EnvFollower: {
    label: "EnvFollower",
    category: "modulator",
    color: "#c90",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Follows how loud a sound is",
  },
  LFO: {
    label: "LFOC",
    category: "modulator",
    color: "#c60",
    inputs: [],
    outputs: ["Slv", "Out"],
    modInputs: ["RateMod"],
    description: "LFO with five waves",
  },
  LFOA: {
    label: "LFOA",
    category: "modulator",
    color: "#c70",
    inputs: [],
    outputs: ["Slv", "Out"],
    modInputs: ["Rst", "RateMod"],
    description: "LFO with five waves, phase and reset",
  },
  LFOB: {
    label: "LFOB",
    category: "modulator",
    color: "#c68",
    inputs: [],
    outputs: ["Slv", "Out"],
    modInputs: ["Rst", "RateMod", "PwMod"],
    description: "Pulse LFO with variable width",
  },
  LFOSlvA: {
    label: "LFOSlvA",
    category: "modulator",
    color: "#b70",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: ["Rst"],
    description: "Slave LFO with five waves, phase and reset",
  },
  LFOSlvB: {
    label: "LFOSlvB",
    category: "modulator",
    color: "#b70",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Slave LFO, sawtooth",
  },
  LFOSlvC: {
    label: "LFOSlvC",
    category: "modulator",
    color: "#b70",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Slave LFO, sine",
  },
  LFOSlvD: {
    label: "LFOSlvD",
    category: "modulator",
    color: "#b70",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Slave LFO, square",
  },
  LFOSlvE: {
    label: "LFOSlvE",
    category: "modulator",
    color: "#b70",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Slave LFO, triangle",
  },
  ClkGen: {
    label: "Clock",
    category: "modulator",
    color: "#c95",
    inputs: ["Reset"],
    outputs: ["Clk24", "Clk4", "Sync", "Slv"],
    modInputs: [],
    description: "Clock generator with BPM control",
  },
  ClkRndGen: {
    label: "ClkRndGen",
    category: "modulator",
    color: "#c65",
    inputs: ["Clk"],
    outputs: ["Out"],
    modInputs: [],
    description: "New random value at each clock",
  },
  RndStepGen: {
    label: "RndStepGen",
    category: "modulator",
    color: "#c65",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Random steps at a steady rate",
  },
  RandomGen: {
    label: "Random",
    category: "modulator",
    color: "#c65",
    inputs: ["Mst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Smooth random signal",
  },
  RndPulsGen: {
    label: "RndPulsGen",
    category: "modulator",
    color: "#c65",
    inputs: [],
    outputs: ["Out"],
    modInputs: [],
    description: "Random pulses",
  },
  PatternGen: {
    label: "PatternGen",
    category: "modulator",
    color: "#ca6",
    inputs: ["Clk", "Rst"],
    outputs: ["Out"],
    modInputs: ["PatMod"],
    description: "16384 fixed patterns of up to 128 steps",
  },
  PortamentoA: {
    label: "PortamentoA",
    category: "control",
    color: "#c75",
    inputs: ["In", "On"],
    outputs: ["Out"],
    modInputs: [],
    description: "Glides between values, while On is high or unpatched",
  },
  EventSeq: {
    label: "EvtSeq",
    category: "modulator",
    color: "#ca5",
    inputs: ["Clk", "Rst"],
    outputs: ["Out1", "Out2"],
    modInputs: [],
    description: "16-step event/trigger sequencer",
  },
  CtrlSeq: {
    label: "CtrlSq",
    category: "modulator",
    color: "#cb6",
    inputs: ["Clk", "Rst"],
    outputs: ["Out"],
    modInputs: [],
    description: "16-step control value sequencer",
  },
  NoteSeqA: {
    label: "NtSeqA",
    category: "modulator",
    color: "#cc7",
    inputs: ["Clk", "Rst"],
    outputs: ["Note", "Gate"],
    modInputs: [],
    description: "16-step note sequencer with gate",
  },
  NoteSeqB: {
    label: "NtSeqB",
    category: "modulator",
    color: "#cd8",
    inputs: ["Clk", "Rst"],
    outputs: ["Note", "Gate"],
    modInputs: [],
    description: "16-step piano roll sequencer",
  },
  // ── Level ──
  Amplifier: {
    label: "Amp",
    category: "level",
    color: "#66a",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Fixed-gain amplifier (0.25–4.0×)",
  },
  GainControl: {
    label: "GnCtrl",
    category: "level",
    color: "#67a",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["Ctrl"],
    description: "Voltage-controlled amplifier with Unipolar toggle",
  },
  Mixer3: {
    label: "Mix3",
    category: "level",
    color: "#669",
    inputs: ["In1", "In2", "In3"],
    outputs: ["Out"],
    modInputs: [],
    description: "3-channel mixer",
  },
  Mixer8: {
    label: "Mix8",
    category: "level",
    color: "#668",
    inputs: ["In1", "In2", "In3", "In4", "In5", "In6", "In7", "In8"],
    outputs: ["Out"],
    modInputs: [],
    description: "8-channel mixer",
  },
  XFade: {
    label: "X-Fade",
    category: "level",
    color: "#66b",
    inputs: ["InA", "InB"],
    outputs: ["Out"],
    modInputs: ["FadeMod"],
    description: "Crossfader between two inputs",
  },
  Panner: {
    label: "Pan",
    category: "level",
    color: "#6a6",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["PanMod"],
    description: "Stereo panner",
  },
  Fade1to2: {
    label: "1to2",
    category: "level",
    color: "#66c",
    inputs: ["In"],
    outputs: ["Out1", "Out2"],
    modInputs: [],
    description: "Fades one input between two outputs; silent at centre",
  },
  Fade2to1: {
    label: "2to1",
    category: "level",
    color: "#66d",
    inputs: ["In1", "In2"],
    outputs: ["Out"],
    modInputs: [],
    description: "Fades between two inputs; silent at centre",
  },
  LevMult: {
    label: "LvMult",
    category: "level",
    color: "#76a",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Fixed gain from -127 (inverted) to +127 (unity)",
  },
  LevAdd: {
    label: "LvAdd",
    category: "level",
    color: "#77a",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Adds a fixed offset to a signal",
  },
  OnOff: {
    label: "OnOff",
    category: "level",
    color: "#56a",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "On/off switch; steady high level when nothing is patched in",
  },
  Switch4to1: {
    label: "4-1Sw",
    category: "level",
    color: "#569",
    inputs: ["In1", "In2", "In3", "In4"],
    outputs: ["Out"],
    modInputs: [],
    description: "Routes one of four inputs to the output",
  },
  Switch1to4: {
    label: "1-4Sw",
    category: "level",
    color: "#568",
    inputs: ["In"],
    outputs: ["Out1", "Out2", "Out3", "Out4"],
    modInputs: [],
    description: "Routes the input to one of four outputs",
  },
  // ── Effects ──
  Delay: {
    label: "Delay",
    category: "effect",
    color: "#4899bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Delay effect with feedback",
  },
  ShortDelay: {
    label: "ShDly",
    category: "effect",
    color: "#489abb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["TimeMod"],
    description: "Short delay for flanging (0-2.65ms)",
  },
  Chorus: {
    label: "Chorus",
    category: "effect",
    color: "#48a9bb",
    inputs: ["In"],
    outputs: ["L", "R"],
    modInputs: [],
    description: "Stereo chorus effect",
  },
  Shaper: {
    label: "Shaper",
    category: "effect",
    color: "#4a80bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Waveshaper with drive control",
  },
  Clip: {
    label: "Clip",
    category: "effect",
    color: "#4a78bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["ClipMod"],
    description: "Hard clipping of the peaks above a limit",
  },
  Overdrive: {
    label: "OvrDrv",
    category: "effect",
    color: "#4a70bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["DriveMod"],
    description: "Warm distortion",
  },
  WaveWrapper: {
    label: "Wrap",
    category: "effect",
    color: "#4a68bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["WrapMod"],
    description: "Folds the peaks back instead of clipping them",
  },
  Quantizer: {
    label: "Quant",
    category: "effect",
    color: "#4a60bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Bit reducer, 12 bits down to 1",
  },
  SampleHold: {
    label: "S&H",
    category: "effect",
    color: "#4660bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["Trig"],
    description: "Keeps the input as it was at the last trigger",
  },
  Diode: {
    label: "Diode",
    category: "effect",
    color: "#5260bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Half- or full-wave rectifier",
  },
  Phaser: {
    label: "Phaser",
    category: "effect",
    color: "#5660bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["FreqMod", "SpreadMod"],
    description: "One to six notches that sweep through the sound",
  },
  InvLevShift: {
    label: "InvLS",
    category: "effect",
    color: "#5a60bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Inverts a signal or shifts it to one polarity",
  },
  Compressor: {
    label: "Comp",
    category: "effect",
    color: "#5c60bb",
    inputs: ["InL", "InR", "Side"],
    outputs: ["L", "R"],
    modInputs: [],
    description: "Evens out how loud a sound is, with a limiter",
  },
  Expander: {
    label: "Expander",
    category: "effect",
    color: "#5e60bb",
    inputs: ["InL", "InR", "Side"],
    outputs: ["L", "R"],
    modInputs: [],
    description: "Turns quiet sounds down, with a gate",
  },
  Digitizer: {
    label: "Digitizer",
    category: "effect",
    color: "#6260bb",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: ["RateMod"],
    description: "Lowers the sample rate and the bits",
  },
  RingMod: {
    label: "RngMod",
    category: "effect",
    color: "#6260bb",
    inputs: ["In", "Mod"],
    outputs: ["Out"],
    modInputs: ["DepthMod"],
    description: "From dry through amplitude to ring modulation",
  },
  // ── I/O ──
  Keyboard: {
    label: "Keys",
    category: "io",
    color: "#777",
    inputs: [],
    outputs: ["Note", "Gate", "Vel", "RelVel"],
    modInputs: [],
    description: "Keyboard - Play notes with keys",
  },
  MIDIGlobal: {
    label: "MIDIGlobal",
    category: "io",
    color: "#777",
    inputs: [],
    outputs: ["Clock", "Sync", "Active"],
    modInputs: [],
    description: "One clock for the whole patch, its own or a MIDI device's",
  },
  KeyboardPatch: {
    label: "KeyboardPatch",
    category: "io",
    color: "#777",
    inputs: [],
    outputs: ["Note", "Gate", "Vel", "RelVel"],
    modInputs: [],
    description: "The latest key, with one gate until the last key is up",
  },
  NoteDetect: {
    label: "NoteDetect",
    category: "io",
    color: "#777",
    inputs: [],
    outputs: ["Gate", "Vel", "RelVel"],
    modInputs: [],
    description: "A gate and velocity from one chosen key",
  },
  KeybSplit: {
    label: "KeybSplit",
    category: "io",
    color: "#777",
    inputs: ["NoteIn", "GateIn", "VelIn"],
    outputs: ["Note", "Gate", "Vel"],
    modInputs: [],
    description: "Passes only the notes between two limits",
  },
  Constant: {
    label: "Constant",
    category: "control",
    color: "#c75",
    inputs: [],
    outputs: ["Out"],
    modInputs: [],
    description: "Sends a steady value",
  },
  Smooth: {
    label: "Smooth",
    category: "control",
    color: "#c75",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Rounds off sudden changes in a control signal",
  },
  PortamentoB: {
    label: "PortamentoB",
    category: "control",
    color: "#c75",
    inputs: ["In", "Jmp"],
    outputs: ["Out"],
    modInputs: [],
    description: "Glides between values, and jumps when Jmp goes high",
  },
  NoteScaler: {
    label: "NoteScaler",
    category: "control",
    color: "#c75",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Scales a control signal to a range in semitones",
  },
  NoteQuant: {
    label: "NoteQuant",
    category: "control",
    color: "#c75",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Rounds a control signal to steps of whole semitones",
  },
  KeyQuant: {
    label: "KeyQuant",
    category: "control",
    color: "#c75",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Rounds a control signal to the notes you pick",
  },
  PartialGen: {
    label: "PartialGen",
    category: "control",
    color: "#c75",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Turns a control signal into steps along the harmonics",
  },
  ControlMixer: {
    label: "ControlMixer",
    category: "control",
    color: "#c75",
    inputs: ["In1", "In2"],
    outputs: ["Out"],
    modInputs: [],
    description: "Mixes two control signals",
  },
  NoteVelScal: {
    label: "NoteVelScal",
    category: "control",
    color: "#c75",
    inputs: ["Vel", "Note"],
    outputs: ["Out"],
    modInputs: [],
    description: "Sets a level from the note and its velocity",
  },
  PosEdgeDelay: {
    label: "PosEdgeDelay",
    category: "logic",
    color: "#a94",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Delays the start of a gate",
  },
  NegEdgeDelay: {
    label: "NegEdgeDelay",
    category: "logic",
    color: "#a94",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Delays the end of a gate",
  },
  Pulse: {
    label: "Pulse",
    category: "logic",
    color: "#a94",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Turns the start of a gate into a pulse of a set length",
  },
  LogicDelay: {
    label: "LogicDelay",
    category: "logic",
    color: "#a94",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "Delays a whole gate",
  },
  LogicInv: {
    label: "LogicInv",
    category: "logic",
    color: "#a94",
    inputs: ["In"],
    outputs: ["Out"],
    modInputs: [],
    description: "High while the input is low",
  },
  LogicProc: {
    label: "LogicProc",
    category: "logic",
    color: "#a94",
    inputs: ["In1", "In2"],
    outputs: ["Out"],
    modInputs: [],
    description: "Combines two gates: AND, OR or XOR",
  },
  CompareLev: {
    label: "CompareLev",
    category: "logic",
    color: "#a94",
    inputs: ["A"],
    outputs: ["Out"],
    modInputs: [],
    description: "High while a signal is at or above a set level",
  },
  CompareAB: {
    label: "CompareAB",
    category: "logic",
    color: "#a94",
    inputs: ["A", "B"],
    outputs: ["Out"],
    modInputs: [],
    description: "High while signal A is at or above signal B",
  },
  ClkDiv: {
    label: "ClkDiv",
    category: "logic",
    color: "#a94",
    inputs: ["Clk", "Rst"],
    outputs: ["Out"],
    modInputs: [],
    description: "Divides a clock by 1 to 128",
  },
  ClkDivFix: {
    label: "ClkDivFix",
    category: "logic",
    color: "#a94",
    inputs: ["Clk", "Rst"],
    outputs: ["Out8", "OutT8", "Out16"],
    modInputs: [],
    description: "Divides 24 pulses a beat into 8ths, 8th triplets and 16ths",
  },
  AudioIn: {
    label: "AudioIn",
    category: "io",
    color: "#777",
    inputs: [],
    outputs: ["L", "R"],
    modInputs: [],
    description: "Sound from a microphone or audio interface",
  },
  PolyAreaIn: {
    label: "PolyAreaIn",
    category: "io",
    color: "#777",
    inputs: [],
    outputs: ["L", "R"],
    modInputs: [],
    description: "Receives what output modules send to CVA",
  },
  Output1: {
    label: "1 Out",
    category: "io",
    color: "#555",
    inputs: ["In"],
    outputs: [],
    modInputs: [],
    description: "One sound to one speaker, or to PolyAreaIn",
  },
  Output4: {
    label: "4 Out",
    category: "io",
    color: "#555",
    inputs: ["In1", "In2", "In3", "In4"],
    outputs: [],
    modInputs: [],
    description: "Four sounds: 1 and 3 left, 2 and 4 right",
  },
  Output: {
    label: "Out",
    category: "io",
    color: "#555",
    inputs: ["InL", "InR"],
    outputs: [],
    modInputs: [],
    description: "Master audio output",
  },
};

// The toolbar's tabs: the manual's module groups in its order, each split into
// sets with a line between them. Delay
// is our own, so it comes last in the group it suits.
const TOOLBAR_GROUPS = [
  { key: "io", label: "In/Out", sets: [["Keyboard", "KeyboardPatch", "MIDIGlobal", "AudioIn", "PolyAreaIn"], ["Output1", "Output", "Output4"], ["NoteDetect", "KeybSplit"]] },
  { key: "osc", label: "Osc", sets: [["MasterOsc", "OscA", "OscB", "OscC", "SpectralOsc", "FormantOsc"], ["OscSlvA", "OscSlvB", "OscSlvC", "OscSlvD", "OscSlvE", "OscSineBank", "OscSlvFM"], ["Noise"], ["PercOsc", "DrumSynth"]] },
  { key: "lfo", label: "LFO", sets: [["LFOA", "LFOB", "LFO"], ["LFOSlvA", "LFOSlvB", "LFOSlvC", "LFOSlvD", "LFOSlvE"], ["ClkGen"], ["ClkRndGen", "RndStepGen", "RandomGen", "RndPulsGen"], ["PatternGen"]] },
  { key: "env", label: "Env", sets: [["ADSREnv", "ADEnv", "ModEnv", "AHDEnv", "MultiEnv"], ["EnvFollower"]] },
  { key: "filter", label: "Filter", sets: [["FilterA", "FilterB", "FilterC"], ["FilterD", "FilterE", "FilterF"], ["VocalFilter", "FilterBank"], ["EqMid", "EqShelving"]] },
  { key: "mixer", label: "Mixer", sets: [["Mixer3", "Mixer8"], ["GainControl", "XFade", "Panner", "Fade1to2", "Fade2to1"], ["LevMult", "LevAdd"], ["OnOff", "Switch4to1", "Switch1to4"], ["Amplifier"]] },
  { key: "audio", label: "Audio", sets: [["Clip", "Overdrive", "WaveWrapper"], ["Quantizer", "ShortDelay", "SampleHold", "Diode", "Chorus", "Phaser"], ["InvLevShift"], ["Shaper"], ["Compressor", "Expander"], ["RingMod", "Digitizer"], ["Delay"]] },
  { key: "ctrl", label: "Ctrl", sets: [["Constant"], ["Smooth", "PortamentoA", "PortamentoB"], ["NoteScaler", "NoteQuant", "KeyQuant", "PartialGen"], ["ControlMixer", "NoteVelScal"]] },
  { key: "logic", label: "Logic", sets: [["PosEdgeDelay", "NegEdgeDelay", "Pulse", "LogicDelay"], ["LogicInv", "LogicProc"], ["CompareLev", "CompareAB"], ["ClkDiv", "ClkDivFix"]] },
  { key: "seq", label: "Seq", sets: [["EventSeq", "CtrlSeq", "NoteSeqA", "NoteSeqB"]] },
];

// ─── Signal-type taxonomy (4 classes, per BORED_MODULAR_DESIGN.md) ──────────
// Colours match the spec's connector-colour scheme: audio=red, control=blue,
// logic=yellow, slave=grey. Replaces the previous direction-based scheme
// (output=red / audio-in=blue / mod-in=yellow).

const SIGNAL_TYPE_COLORS = {
  audio: "#f44",
  control: "#4cf",
  logic: "#fc0",
  slave: "#9aa",
};

// Per-module overrides for ports whose signal type can't be derived from the
// port name alone. Spec source: sourcemats/MODULE_LAYOUTS.md.
const PORT_SIGNAL_TYPE_OVERRIDES = {
  OscA: { Pitch1: "audio", Pitch2: "audio", FmMod: "audio", PWMod: "audio" },
  OscB: { FmMod: "audio" },
  OscC: { PitchMod: "audio" },
  OscSlvB: { PwMod: "audio" },
  PercOsc: { Trig: "audio" },
  ADSREnv: { Amp: "control" },
  ADEnv: { Amp: "control" },
  ModEnv: { Amp: "control" },
  AHDEnv: { Amp: "control" },
  MultiEnv: { Amp: "control" },
  EnvFollower: { Out: "control" },
  FilterE: { FreqMod1: "audio", FreqMod2: "audio", ResMod: "audio" },
  GainControl: { Ctrl: "audio" },
  XFade: { FadeMod: "audio" },
  Panner: { PanMod: "audio" },
  Clip: { ClipMod: "audio" },
  WaveWrapper: { WrapMod: "audio" },
  RingMod: { DepthMod: "audio" },
  // Module outputs that the default-by-name fallback assumes are audio but the
  // spec marks as control or logic. Without these, every cable from these
  // modules renders red instead of blue / yellow.
  LFO: { Out: "control" },
  LFOA: { Out: "control" },
  LFOB: { Out: "control" },
  LFOSlvA: { Out: "control" },
  LFOSlvB: { Out: "control" },
  LFOSlvC: { Out: "control" },
  LFOSlvD: { Out: "control" },
  LFOSlvE: { Out: "control" },
  ClkRndGen: { Out: "control" },
  RndStepGen: { Out: "control" },
  RandomGen: { Out: "control" },
  RndPulsGen: { Out: "logic" },
  PatternGen: { Out: "control" },
  CtrlSeq: { Out: "control" },
  EventSeq: { Out1: "logic", Out2: "logic" },
  // Control Modifiers: blue, but for the two that act on a gate.
  Constant: { Out: "control" },
  Smooth: { In: "control", Out: "control" },
  PortamentoA: { In: "control", On: "logic", Out: "control" },
  PortamentoB: { In: "control", Jmp: "logic", Out: "control" },
  NoteScaler: { In: "control", Out: "control" },
  NoteQuant: { In: "control", Out: "control" },
  KeyQuant: { In: "control", Out: "control" },
  PartialGen: { In: "control", Out: "control" },
  ControlMixer: { In1: "control", In2: "control", Out: "control" },
  NoteVelScal: { Vel: "control", Note: "control", Out: "control" },
  MIDIGlobal: { Clock: "logic", Active: "logic" },
  KeybSplit: { NoteIn: "control", GateIn: "logic", VelIn: "control" },
  // Logic: yellow, but for the levels that are compared.
  PosEdgeDelay: { In: "logic", Out: "logic" },
  NegEdgeDelay: { In: "logic", Out: "logic" },
  Pulse: { In: "logic", Out: "logic" },
  LogicDelay: { In: "logic", Out: "logic" },
  LogicInv: { In: "logic", Out: "logic" },
  LogicProc: { In1: "logic", In2: "logic", Out: "logic" },
  CompareLev: { A: "control", Out: "logic" },
  CompareAB: { A: "control", B: "control", Out: "logic" },
  ClkDiv: { Out: "logic" },
  ClkDivFix: { Out8: "logic", OutT8: "logic", Out16: "logic" },
};

// kind: "output" | "input" | "modInput"
// moduleType (optional): when supplied, PORT_SIGNAL_TYPE_OVERRIDES is checked first.
function getPortSignalType(portName, kind, moduleType) {
  if (moduleType) {
    const override = PORT_SIGNAL_TYPE_OVERRIDES[moduleType]?.[portName];
    if (override) return override;
  }
  if (kind === "output") {
    if (portName === "Slv") return "slave";
    if (portName === "Gate" || portName === "Clk24" || portName === "Clk4" || portName === "Sync") return "logic";
    if (portName === "Note" || portName === "Vel" || portName === "RelVel" || portName === "Env") return "control";
    return "audio";
  }
  if (kind === "input") {
    if (portName === "Mst") return "slave";
    if (portName === "Clk" || portName === "Rst" || portName === "Reset") return "logic";
    return "audio";
  }
  // modInput
  if (portName === "AM" || /^AM\d$/.test(portName) || portName === "FMA" || portName === "FMB" || portName === "Amp") return "audio";
  if (portName === "Gate" || portName === "Trig" || portName === "Retrig" || portName === "Rst") return "logic";
  return "control";
}

function getPortColor(portName, kind, moduleType) {
  return SIGNAL_TYPE_COLORS[getPortSignalType(portName, kind, moduleType)];
}

// ─── Modulation-input attenuator types (per BORED_MODULAR_DESIGN.md §"Modulation
// Input Attenuator Types", lines 37-40). Each modulation input on a module has
// a knob whose curve is one of:
//   - "I"   Linear      (0=off, 64=half, 127=full).  Used for PW, general-purpose
//   - "II"  Exponential (finer control at low end).  Used for pitch, FM
//   - "III" Amplified   (0=off, 64=unaffected, 127=2×). Used for filter freq
// Ports absent from a module's entry have no attenuator: either fixed 1:1 (AM
// modulation, Amp inputs), or logic (Trig/Gate/Clk/Rst).
// ─────────────────────────────────────────────────────────────────────────────

const PORT_ATTENUATOR_TYPES = {
  // Oscillators
  MasterOsc: { Pitch1: "II", Pitch2: "II" },
  OscA: { Pitch1: "II", Pitch2: "II", FmMod: "II", PWMod: "I" },
  OscB: { Pitch1: "II", Pitch2: "II", FmMod: "II" },
  OscC: { PitchMod: "II", FMA: "II" }, // AM fixed 1:1
  SpectralOsc: { Pitch1: "II", Pitch2: "II", FMA: "II", ShapeMod: "I" },
  FormantOsc: { Pitch1: "II", Pitch2: "II" },
  OscSlvA: { FMA: "II" }, // AM fixed 1:1, Sync no attenuator
  OscSlvB: { PwMod: "I" },
  OscSlvC: { FMA: "II" },
  OscSlvD: { FMA: "II" },
  OscSlvE: { FMA: "II" }, // AM fixed 1:1
  OscSlvFM: { FMB: "II" },
  // OscSineBank AM1-6 fixed 1:1; no attenuators per spec line 267
  PercOsc: { PitchMod: "II" }, // Amp fixed 1:1, Trig audio-rate trigger (no curve)
  DrumSynth: { PitchMod: "II", VelMod: "I" }, // Trig is logic
  // Filters
  FilterC: { FreqMod: "III", ResMod: "I" },
  FilterD: { FreqMod: "III" },
  FilterE: { FreqMod1: "III", FreqMod2: "III", ResMod: "I" },
  FilterF: { FreqMod1: "III", FreqMod2: "III" },
  VocalFilter: { FreqMod: "II", VowelMod: "I" },
  // Modulators (Gate/Retrig/Rst are logic, no attenuators)
  ModEnv: { AttackMod: "I", DecayMod: "I", SustainMod: "I", ReleaseMod: "I" }, // Amp fixed 1:1
  AHDEnv: { AttackMod: "I", HoldMod: "I", DecayMod: "I" },
  LFO: { RateMod: "II" },
  LFOA: { RateMod: "II" },
  LFOB: { RateMod: "II", PwMod: "I" },
  // Level
  GainControl: { Ctrl: "I" },
  XFade: { FadeMod: "I" },
  Panner: { PanMod: "I" },
  // Effects
  ShortDelay: { TimeMod: "I" },
  Clip: { ClipMod: "I" },
  Overdrive: { DriveMod: "I" },
  WaveWrapper: { WrapMod: "I" },
  RingMod: { DepthMod: "I" },
  Phaser: { FreqMod: "I", SpreadMod: "I" },
  Digitizer: { RateMod: "I" },
};

function getModInputAttenuatorType(moduleType, portName) {
  return PORT_ATTENUATOR_TYPES[moduleType]?.[portName] || null;
}

// The type II line in the graph of the v3.0 manual, page 33: nearly flat at first,
// and a tenth at 12 o'clock. The formula is ours, and follows the drawn line to
// within about 8% from a setting of 10 up. attenuatorPosition goes back.
const typeTwo = (at) => 0.095 * Math.pow(at, 1.7) + 0.905 * Math.pow(at, 4);
function attenuatorPosition(gain) {
  let [low, high] = [0, 1];
  if (gain <= low) return low;
  if (gain >= high) return high;
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2;
    if (typeTwo(middle) < gain) low = middle;
    else high = middle;
  }
  return high;
}

// Apply the spec attenuator curve to a knob position. The audio engine
// stores knob values in their natural param range [min..max]; this helper
// returns the value to write to the bound AudioParam.
//   - Type I  (linear):      passthrough
//   - Type II (exponential): typeTwo of the normalized 0..1 position
//   - Type III (amplified):  passthrough — the param goes from 0 to 2, so the
//                             signal itself is at 12 o'clock
function applyAttenuatorCurve(value, min, max, curve) {
  if (!curve || curve === "I" || curve === "III") return value;
  if (max === min) return value;
  if (curve === "II") {
    const span = max - min;
    const norm = (value - min) / span;
    const clamped = Math.max(0, Math.min(1, norm));
    return min + typeTwo(clamped) * span;
  }
  return value;
}

// LevMult and LevAdd hold a knob position on a -max..max scale. In Uni mode the
// same position reads on a 0..max scale; bipolarPosition goes back.
const unipolarValue = (position, max) => (position + max) / 2;
const bipolarPosition = (value, max) => value * 2 - max;

// Sequencer module types: the only custom UIs that poll engine state
// (_currentStep, pattern arrays) at render time, so the only modules whose
// step display needs a live polling tick in the renderer. A new sequencer
// module must be added here alongside its MODULE_DEFS/TOOLBAR_GROUPS entries,
// or its step LED will freeze (memoized modules re-render only on prop
// changes, so nothing errors — the display just stops advancing).
const SEQ_TYPES = new Set(["EventSeq", "CtrlSeq", "NoteSeqA", "NoteSeqB"]);

export {
  MODULE_DEFS,
  TOOLBAR_GROUPS,
  SEQ_TYPES,
  SIGNAL_TYPE_COLORS,
  PORT_SIGNAL_TYPE_OVERRIDES,
  PORT_ATTENUATOR_TYPES,
  getPortSignalType,
  getPortColor,
  getModInputAttenuatorType,
  applyAttenuatorCurve,
  attenuatorPosition,
  bipolarPosition,
  unipolarValue,
};
