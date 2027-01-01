// The patch's own portamento (v3.0 manual, pages 58 and 84): notes from the keys
// slide to the next one. It has no module, and works with one voice only.

const PORTA_TOP = 127;
const [SHORTEST, LONGEST] = [0.0053, 1.355]; // seconds, as the Portamento modules
const NO_PORTAMENTO = { time: 0, auto: false };

// The manual gives no times for it, so these are the modules', by ratio.
const portamentoTime = (position) => (position > 0
  ? SHORTEST * Math.pow(LONGEST / SHORTEST, (position - 1) / (PORTA_TOP - 1)) : 0);

// `auto` slides only while another key is down. Files are not to be trusted.
const readPortamento = (saved) => ({
  time: Number.isFinite(saved?.time) ? Math.max(0, Math.min(PORTA_TOP, Math.round(saved.time))) : 0,
  auto: saved?.auto === true,
});

export { NO_PORTAMENTO, PORTA_TOP, portamentoTime, readPortamento };
