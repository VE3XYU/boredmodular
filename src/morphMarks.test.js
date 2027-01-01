import { renderToStaticMarkup } from "react-dom/server";
import { LcdDisplay, MORPH_COLORS, PanelButton, PanelSelect, PanelSlider, SvgKnob } from "./PanelControls";

// What a control shows of the morph group that moves it (v3.0 manual, page 41):
// the group's colour, the range as a sector, and where the morph has it now.
const draw = (control) => {
  const box = document.createElement("div");
  box.innerHTML = renderToStaticMarkup(<svg>{control}</svg>);
  return box;
};
const at = { x: 50, y: 50 };
const param = { min: 0, max: 100, value: 20 };
const mark = { value: 50, ends: [{ group: 2, to: 80 }] };
const range = (box) => [...box.querySelectorAll("[data-morph-range]")];
const now = (box) => Number(box.querySelector("[data-morph-now]").getAttribute("data-morph-now"));

test("a knob without a morph has no marks", () => {
  const box = draw(<SvgKnob {...at} r={10} name="a" param={param} color="#123456" />);
  expect(box.innerHTML).not.toMatch(/data-morph/);
  MORPH_COLORS.forEach((color) => expect(box.innerHTML).not.toContain(color));
});

test("a knob shows its range, where the morph has it, and where it stands", () => {
  const box = draw(<SvgKnob {...at} r={10} name="a" param={param} mark={mark} color="#123456" />);
  expect(range(box).map((el) => el.getAttribute("data-morph-range"))).toEqual(["0.2 0.8"]);
  expect(range(box)[0].getAttribute("fill")).toBe(MORPH_COLORS[2]);
  expect(now(box)).toBe(0.5);
  expect(box.querySelector("[data-setting]").getAttribute("transform")).toBe("rotate(-81 50 50)");
  expect(box.innerHTML).not.toContain("#123456");
});

test("a range that goes down, one that goes nowhere, and one by ratio", () => {
  const knob = (p, m) => draw(<SvgKnob {...at} r={10} name="a" param={p} mark={m} color="#123456" />);
  expect(range(knob(param, { value: 10, ends: [{ group: 0, to: 0 }] }))[0].getAttribute("data-morph-range")).toBe("0.2 0");
  const none = knob(param, { value: 20, ends: [{ group: 0, to: 20 }] });
  expect(range(none)).toHaveLength(0);
  expect(none.innerHTML).toContain(MORPH_COLORS[0]);
  const log = knob({ min: 1, max: 100, value: 1, taper: "log" }, { value: 10, ends: [{ group: 0, to: 100 }] });
  expect(now(log)).toBeCloseTo(0.5);
});

test("a slider and a display without a knob show the same", () => {
  [
    <PanelSlider {...at} w={10} h={60} name="a" param={param} mark={mark} color="#123456" />,
    <LcdDisplay {...at} w={30} h={13} text="20" param={param} mark={mark} />,
  ].forEach((control) => {
    const box = draw(control);
    expect(range(box)[0].getAttribute("data-morph-range")).toBe("0.2 0.8");
    expect(now(box)).toBe(0.5);
    expect(box.innerHTML).toContain(MORPH_COLORS[2]);
  });
});

test("of a selector's buttons, those in the range have the colour, and the one it is on now is lit in it", () => {
  const options = ["lo", "mid", "hi", "sub"];
  const selector = { options, value: "lo" };
  const button = (value, now) => {
    const box = draw(<PanelButton {...at} w={20} h={13} text={value} on={value === "lo"} value={value} param={selector} mark={{ value: now, ends: [{ group: 1, to: "hi" }] }} />);
    return [box.querySelector("rect").getAttribute("stroke") === MORPH_COLORS[1], box.querySelector("rect").getAttribute("fill") === MORPH_COLORS[1]];
  };
  expect(options.map((o) => button(o, "mid"))).toEqual([[true, false], [true, true], [true, false], [false, false]]);
  expect(button("lo", "lo")).toEqual([true, false]); // lit as always
});

test("an on/off button has the colour while the morph has it the other way", () => {
  const fill = (value, now) => draw(
    <PanelButton {...at} w={14} h={13} text="B" toggle on={value === "on"} value="on" param={{ options: ["off", "on"], value }} mark={{ value: now, ends: [{ group: 0, to: value === "on" ? "off" : "on" }] }} />,
  ).querySelector("rect").getAttribute("fill") === MORPH_COLORS[0];
  expect([fill("off", "off"), fill("off", "on"), fill("on", "on"), fill("on", "off")]).toEqual([false, true, false, true]);
});

test("a menu says what the morph has chosen", () => {
  const select = { options: ["lo", "hi"], value: "lo" };
  const box = draw(<PanelSelect {...at} w={40} h={14} param={select} mark={{ value: "hi", ends: [{ group: 3, to: "hi" }] }} onChange={() => {}} />);
  expect(box.querySelector("select").title).toBe("Morph 4 has it at hi");
  expect(box.querySelector("select").style.borderColor).toBeTruthy();
});
