import { renderToStaticMarkup } from "react-dom/server";
import BoredModularEmulator from "./BoredModularEmulator";
import { ParamNumericInput } from "./PanelControls";

// Safari only knows the prefixed property, and React does not add prefixes.
// The markup is checked as text because jsdom drops styles it does not know.
const firstStyle = (html, tag) => html.match(new RegExp(`<${tag}[^>]* style="([^"]*)"`))[1];

test("dragging anywhere in the app selects no text, in Safari too", () => {
  const style = firstStyle(renderToStaticMarkup(<BoredModularEmulator />), "div");
  expect(style).toMatch(/(^|;)user-select:none/);
  expect(style).toMatch(/(^|;)-webkit-user-select:none/);
});

test("a number being typed can still be selected", () => {
  const html = renderToStaticMarkup(
    <svg><ParamNumericInput x={0} y={0} w={40} h={15} value={1} color="#fff" onCommit={() => {}} onCancel={() => {}} /></svg>
  );
  expect(firstStyle(html, "input")).toMatch(/(^|;)-webkit-user-select:text/);
});
