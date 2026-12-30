// The menu behind a right-click (Ctrl-click on a Mac) on the canvas background:
// the toolbar's module groups, each opening a list of its modules, as in the
// manual (v3.0, pages 24 and 86). Choosing one leaves an outline of the module at
// the pointer until a click puts it down.
//
// A right-click on a module opens a short menu instead (ItemMenu).

import { useEffect, useRef, useState } from "react";
import { TOOLBAR_GROUPS } from "./moduleDefs";
import { MODULE_WIDTH, getModuleHeight } from "./moduleLayout";
import { PANELS } from "./modulePanels";

const ROW = 24;
const PAD = 3; // border and padding above the first row, and below the last
const GROUP_W = 96;
const LIST_W = 150;
const RULE = 7; // the line between two sets

const listHeight = (group) => group.sets.flat().length * ROW + (group.sets.length - 1) * RULE + 2 * PAD;

// Where the menu opened at `at` goes, and the list of group number `open` beside
// it, kept inside the window. The list goes on the left if the right has no room.
function placeMenus(at, open, win) {
  const height = TOOLBAR_GROUPS.length * ROW + 2 * PAD;
  const menu = { left: inWindow(at.x, GROUP_W, win.width), top: inWindow(at.y, height, win.height), width: GROUP_W, height };
  if (open === null) return { menu, sub: null };
  const h = listHeight(TOOLBAR_GROUPS[open]);
  const right = menu.left + GROUP_W - 2;
  const left = right + LIST_W <= win.width ? right : menu.left - LIST_W + 2;
  return { menu, sub: { left, top: inWindow(menu.top + open * ROW, h, win.height), width: LIST_W, height: h } };
}

const boxStyle = {
  position: "fixed",
  zIndex: 1000,
  boxSizing: "border-box",
  padding: PAD - 1,
  background: "#9a9a9a",
  border: "1px solid #000",
  boxShadow: "2px 2px 6px rgba(0,0,0,0.5)",
  color: "#111",
  fontFamily: "'Pixel Operator', 'DM Mono', monospace",
  fontSize: 16,
};

// Plain divs, not buttons: a focused button would take the space bar, which is
// the gate.
function Row({ on, children, ...rest }) {
  return (
    <div
      role="menuitem"
      style={{
        display: "flex",
        justifyContent: "space-between",
        height: ROW,
        lineHeight: `${ROW}px`,
        padding: "0 8px",
        background: on ? "#1414d2" : "transparent",
        color: on ? "#fff" : "inherit",
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

// Closes a menu at a click elsewhere. Capture phase: jacks and knobs keep their
// mouse events to themselves.
function useClickAway(ref, onClose) {
  useEffect(() => {
    const onDown = (e) => { if (!ref.current.contains(e.target)) onClose(); };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("resize", onClose);
    };
  }, [ref, onClose]);
}

const inWindow = (pos, size, room) => Math.max(0, Math.min(pos, room - size));

function ItemMenu({ at, label, items, onClose }) {
  const ref = useRef(null);
  const [over, setOver] = useState(null); // text of the item under the pointer
  useClickAway(ref, onClose);
  const height = items.length * ROW + 2 * PAD;
  const box = { left: inWindow(at.x, GROUP_W, window.innerWidth), top: inWindow(at.y, height, window.innerHeight), width: GROUP_W, height };
  return (
    <div ref={ref} role="menu" aria-label={label} onContextMenu={(e) => e.preventDefault()} style={{ ...boxStyle, ...box }}>
      {items.map(({ text, onPick }) => (
        <Row key={text} on={over === text} onMouseEnter={() => setOver(text)} onMouseLeave={() => setOver(null)} onClick={onPick}>
          {text}
        </Row>
      ))}
    </div>
  );
}

function ModuleMenu({ at, onPick, onClose }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(null); // number of the group whose list shows
  const [over, setOver] = useState(null); // type under the pointer

  useClickAway(ref, onClose);

  const { menu, sub } = placeMenus(at, open, { width: window.innerWidth, height: window.innerHeight });
  const show = (i) => { setOpen(i); setOver(null); };
  return (
    <div ref={ref} onContextMenu={(e) => e.preventDefault()}>
      <div role="menu" aria-label="Module groups" style={{ ...boxStyle, ...menu }}>
        {TOOLBAR_GROUPS.map((g, i) => (
          <Row key={g.key} on={open === i} aria-haspopup="menu" aria-expanded={open === i} onMouseEnter={() => show(i)} onClick={() => show(i)}>
            {g.label}<span>▸</span>
          </Row>
        ))}
      </div>
      {sub && (
        <div role="menu" aria-label={TOOLBAR_GROUPS[open].label} style={{ ...boxStyle, ...sub }}>
          {TOOLBAR_GROUPS[open].sets.map((set, i) => (
            <div key={set[0]} style={i ? { borderTop: "1px solid #5c5c5c", marginTop: 3, paddingTop: 3 } : undefined}>
              {set.map((type) => (
                <Row key={type} on={over === type} onMouseEnter={() => setOver(type)} onMouseLeave={() => setOver(null)} onClick={(e) => onPick(type, e)}>
                  {PANELS[type].title}
                </Row>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Covers the canvas while a chosen module waits for its place. Like the cable
// preview, the outline follows the pointer without rendering the app again.
function PlacingOverlay({ type, mousePosRef, scale, onPlace }) {
  const outline = useRef(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const { x, y } = mousePosRef.current;
      outline.current?.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [mousePosRef, scale]);

  return (
    <g>
      <g ref={outline} pointerEvents="none">
        <rect width={MODULE_WIDTH} height={getModuleHeight(type)} fill="rgba(154,154,154,0.25)" stroke="#fff" strokeDasharray="4 3" />
        <text x={6} y={16} fontSize={16} fill="#fff">{PANELS[type].title}</text>
      </g>
      <rect
        data-placing={type}
        width="100%"
        height="100%"
        fill="transparent"
        style={{ cursor: "copy" }}
        onMouseDown={(e) => {
          e.stopPropagation();
          if (e.button === 0 && !e.ctrlKey) onPlace(e);
        }}
      />
    </g>
  );
}

// Covers the canvas while a module is grabbed, so that the click that puts it down
// does nothing else.
function GrabbedOverlay({ onDrop }) {
  return (
    <rect
      data-grabbing
      width="100%"
      height="100%"
      fill="transparent"
      style={{ cursor: "grabbing" }}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.button === 0 && !e.ctrlKey) onDrop();
      }}
    />
  );
}

export { GrabbedOverlay, ItemMenu, ModuleMenu, PlacingOverlay, placeMenus };
