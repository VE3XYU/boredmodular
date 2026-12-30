// What opened from a .pch file, and what differs from the original. It stays
// until it is closed, and covers no more of the canvas than it needs to.
export default function ImportReport({ report, onClose }) {
  const { name, modules, cables, differences } = report;
  const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return (
    <div
      data-import-report
      role="status"
      aria-label="What opened"
      style={{
        position: "fixed",
        right: 14,
        top: 78,
        width: 330,
        maxHeight: "calc(100vh - 160px)",
        display: "flex",
        flexDirection: "column",
        background: "#141416",
        border: "1px solid #444",
        borderRadius: 6,
        boxShadow: "0 4px 24px rgba(0,0,0,0.6)",
        fontSize: 15,
        lineHeight: 1.4,
        color: "#ddd",
      }}
    >
      <div style={{ padding: "12px 14px 8px", overflowWrap: "anywhere" }}>
        <div style={{ fontSize: 17 }}>{name}</div>
        <div style={{ color: "#bbb" }}>{count(modules, "module")}, {count(cables, "cable")}</div>
      </div>
      <div style={{ padding: "0 14px", overflowY: "auto" }}>
        {differences.length ? (
          <>
            <div style={{ color: "#bbb" }}>Different from the original:</div>
            <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
              {differences.map((line) => <li key={line} style={{ marginBottom: 4 }}>{line}</li>)}
            </ul>
          </>
        ) : "Everything in the file has a match here."}
      </div>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()} // keep Space on the gate
        onClick={onClose}
        style={{ margin: "10px 14px 12px", padding: "5px 0", background: "#222", border: "1px solid #333", borderRadius: 3, color: "#ddd", cursor: "pointer", fontFamily: "inherit", fontSize: 15 }}
      >
        Close
      </button>
    </div>
  );
}
