import {
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type IntentGraph } from "../ir/schema";
import { type StudioPhase } from "../mcp/useMcpAppBridge";

interface Props {
  graph: IntentGraph;
  driftedNodeIds?: Set<string>;
  onLayoutChange: (nodes: { id: string; x: number; y: number }[]) => void;
  onNavigatePhase?: (phase: StudioPhase) => void;
}

interface VisualNode {
  id: string;
  label: string;
  sublabel: string;
  kind: "intent" | "binding" | "assertion" | "invariant";
  x: number;
  y: number;
}

const NODE_WIDTH = 176;
const NODE_HEIGHT = 56;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.0;

const COLORS: Record<VisualNode["kind"], string> = {
  intent: "border-indigo-500 bg-indigo-950/70 text-indigo-200",
  binding: "border-emerald-500/60 bg-emerald-950/60 text-emerald-200",
  assertion: "border-violet-500/60 bg-violet-950/60 text-violet-200",
  invariant: "border-rose-500/70 bg-rose-950/60 text-rose-200",
};

const KIND_PHASE: Record<VisualNode["kind"], StudioPhase> = {
  intent: "p1",
  binding: "p1",
  assertion: "p2",
  invariant: "p3",
};

const KIND_PHASE_LABEL: Record<VisualNode["kind"], string> = {
  intent: "Edit in Phase 1 (Typed NL)",
  binding: "Edit in Phase 1 (Typed NL)",
  assertion: "Edit in Phase 2 (Edge Cases)",
  invariant: "Edit in Phase 3 (Guardrails)",
};

export function SpatialCanvas({
  graph,
  driftedNodeIds,
  onLayoutChange,
  onNavigatePhase,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const userAdjustedViewRef = useRef(false);
  const lastGraphIdRef = useRef(graph.id);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);

  const [panning, setPanning] = useState<{
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const computeDefaultPositions = (g: IntentGraph) => {
    const map = new Map<string, { x: number; y: number }>();
    const BINDING_GAP = 86;
    const INVARIANT_GAP = 80;
    const TOP_Y = 40;

    g.bindings.forEach((b, i) => {
      map.set(b.id, { x: 260, y: TOP_Y + i * BINDING_GAP });
    });

    const bindingsBottomY =
      g.bindings.length > 0
        ? TOP_Y + (g.bindings.length - 1) * BINDING_GAP + NODE_HEIGHT
        : 0;
    const invariantsStartY =
      bindingsBottomY > 0 ? bindingsBottomY + 56 : TOP_Y;

    g.invariants.forEach((inv, i) => {
      map.set(inv.id, { x: 260, y: invariantsStartY + i * INVARIANT_GAP });
    });

    g.assertions.forEach((a, i) => {
      map.set(a.id, { x: 490, y: TOP_Y + i * BINDING_GAP });
    });

    const middleColBottomY =
      g.invariants.length > 0
        ? invariantsStartY + (g.invariants.length - 1) * INVARIANT_GAP + NODE_HEIGHT
        : bindingsBottomY;
    const rightColBottomY =
      g.assertions.length > 0
        ? TOP_Y + (g.assertions.length - 1) * BINDING_GAP + NODE_HEIGHT
        : 0;
    const contentBottomY = Math.max(middleColBottomY, rightColBottomY, TOP_Y + NODE_HEIGHT);
    const rootY = Math.max(
      TOP_Y,
      Math.round((TOP_Y + contentBottomY - NODE_HEIGHT) / 2)
    );
    map.set("intent-root", { x: 30, y: rootY });

    return map;
  };

  const { nodes, edges, defaultPositions } = useMemo(() => {
    const defaults = computeDefaultPositions(graph);
    const savedPositions = new Map(
      (graph.layout?.nodes ?? []).map((n) => [n.id, { x: n.x, y: n.y }])
    );
    const derivedNodes: VisualNode[] = [];
    const derivedEdges: { from: string; to: string }[] = [];

    const getPos = (id: string, fallbackX: number, fallbackY: number) =>
      savedPositions.get(id) ?? defaults.get(id) ?? { x: fallbackX, y: fallbackY };

    const intentRaw = graph.intent?.raw ?? graph.description ?? graph.id;
    derivedNodes.push({
      id: "intent-root",
      label: graph.kind === "pack" ? "Pack" : "Intent",
      sublabel:
        intentRaw.slice(0, 42) +
        (intentRaw.length > 42 ? "..." : ""),
      kind: "intent",
      ...getPos("intent-root", 30, 140),
    });

    graph.bindings.forEach((b, i) => {
      derivedNodes.push({
        id: b.id,
        label: b.phrase,
        sublabel: b.type,
        kind: "binding",
        ...getPos(b.id, 260, 40 + i * 86),
      });
      derivedEdges.push({ from: "intent-root", to: b.id });
    });

    const bindingIds = new Set(graph.bindings.map((b) => b.id));

    const resolveAssertionSource = (
      a: IntentGraph["assertions"][number]
    ): string => {
      if (a.binding_id && bindingIds.has(a.binding_id)) {
        return a.binding_id;
      }
      const haystack = `${a.scenario} ${JSON.stringify(a.input)}`.toLowerCase();
      let bestId: string | null = null;
      let bestScore = 0;

      for (const b of graph.bindings) {
        let score = 0;
        const phraseLower = b.phrase.toLowerCase();
        if (phraseLower.length >= 3 && haystack.includes(phraseLower)) {
          score += 5;
        }
        const tokenSource = `${b.schema_ref ?? ""} ${b.definition}`.toLowerCase();
        const keywords = Array.from(
          new Set(
            tokenSource
              .split(/[^a-z0-9_]+/)
              .filter(
                (w) =>
                  w.length >= 4 &&
                  ![
                    "src",
                    "this",
                    "that",
                    "with",
                    "from",
                    "into",
                    "only",
                    "when",
                    "true",
                    "false",
                  ].includes(w)
              )
          )
        );
        for (const kw of keywords) {
          if (haystack.includes(kw)) score += 1;
        }
        if (score > bestScore) {
          bestScore = score;
          bestId = b.id;
        }
      }
      return bestScore > 0 && bestId ? bestId : "intent-root";
    };

    graph.assertions.forEach((a, i) => {
      derivedNodes.push({
        id: a.id,
        label: a.id,
        sublabel: a.scenario.slice(0, 32),
        kind: "assertion",
        ...getPos(a.id, 490, 40 + i * 86),
      });
      derivedEdges.push({ from: resolveAssertionSource(a), to: a.id });
    });

    graph.invariants.forEach((inv, i) => {
      derivedNodes.push({
        id: inv.id,
        label: inv.rule,
        sublabel: inv.on_violation,
        kind: "invariant",
        ...getPos(inv.id, 260, 320 + i * 80),
      });
      derivedEdges.push({ from: "intent-root", to: inv.id });
    });

    return {
      nodes: derivedNodes,
      edges: derivedEdges,
      defaultPositions: defaults,
    };
  }, [graph]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;

  function clampZoom(z: number) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(z.toFixed(3))));
  }

  function zoomBy(delta: number) {
    userAdjustedViewRef.current = true;
    if (!containerRef.current) {
      setZoom((prev) => clampZoom(prev + delta));
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    setZoom((prevZoom) => {
      const nextZoom = clampZoom(prevZoom + delta);
      if (nextZoom === prevZoom) return prevZoom;
      const ratio = nextZoom / prevZoom;
      setPan((prevPan) => ({
        x: Math.round(cx - (cx - prevPan.x) * ratio),
        y: Math.round(cy - (cy - prevPan.y) * ratio),
      }));
      return nextZoom;
    });
  }

  function fitNodesToView(targetNodes: Array<{ x: number; y: number }>) {
    if (!containerRef.current || targetNodes.length === 0) {
      setPan({ x: 0, y: 0 });
      setZoom(1);
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const minX = Math.min(...targetNodes.map((n) => n.x));
    const minY = Math.min(...targetNodes.map((n) => n.y));
    const maxX = Math.max(...targetNodes.map((n) => n.x + NODE_WIDTH));
    const maxY = Math.max(...targetNodes.map((n) => n.y + NODE_HEIGHT));
    const padding = 36;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const nextZoom = clampZoom(
      Math.min(
        (rect.width - padding * 2) / contentW,
        (rect.height - padding * 2) / contentH,
        1.2
      )
    );
    const nextX = Math.round(
      (rect.width - contentW * nextZoom) / 2 - minX * nextZoom
    );
    const nextY = Math.round(
      (rect.height - contentH * nextZoom) / 2 - minY * nextZoom
    );
    setZoom(nextZoom);
    setPan({ x: nextX, y: nextY });
  }

  function fitToView() {
    userAdjustedViewRef.current = false;
    fitNodesToView(nodes);
  }

  function handleAutoLayout() {
    userAdjustedViewRef.current = false;
    const next = nodes.map((n) => {
      const pos = defaultPositions.get(n.id) ?? { x: n.x, y: n.y };
      return { id: n.id, x: pos.x, y: pos.y };
    });
    onLayoutChange(next);
    fitNodesToView(next);
  }

  // Default to "fit" view on mount, spec switch, and container resize until user pans/zooms/drags
  useEffect(() => {
    if (lastGraphIdRef.current !== graph.id) {
      lastGraphIdRef.current = graph.id;
      userAdjustedViewRef.current = false;
    }
    if (!userAdjustedViewRef.current) {
      fitNodesToView(nodes);
    }
  }, [graph.id, nodes]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!userAdjustedViewRef.current) {
        fitNodesToView(nodes);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [nodes]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      userAdjustedViewRef.current = true;
      const rect = el.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      // Scale smoothly with touchpad/wheel delta instead of fixed 10% jumps per tick
      const clampedDelta = Math.max(-35, Math.min(35, e.deltaY));
      const sensitivity = e.ctrlKey ? 0.004 : 0.0018;
      const factor = Math.exp(-clampedDelta * sensitivity);
      setZoom((prevZoom) => {
        const nextZoom = clampZoom(prevZoom * factor);
        if (nextZoom === prevZoom) return prevZoom;
        const ratio = nextZoom / prevZoom;
        setPan((prevPan) => ({
          x: Math.round(mouseX - (mouseX - prevPan.x) * ratio),
          y: Math.round(mouseY - (mouseY - prevPan.y) * ratio),
        }));
        return nextZoom;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  function handleCanvasPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPanning({
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
    });
  }

  function handleNodePointerDown(
    e: PointerEvent<HTMLDivElement>,
    node: VisualNode
  ) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const worldX = (e.clientX - rect.left - pan.x) / zoom;
    const worldY = (e.clientY - rect.top - pan.y) / zoom;
    setDraggingNode({
      id: node.id,
      offsetX: worldX - node.x,
      offsetY: worldY - node.y,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
    });
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (draggingNode && containerRef.current) {
      const dist = Math.hypot(
        e.clientX - draggingNode.startClientX,
        e.clientY - draggingNode.startClientY
      );
      if (!draggingNode.moved && dist < 4) return;
      if (!draggingNode.moved) {
        userAdjustedViewRef.current = true;
        setDraggingNode((prev) => (prev ? { ...prev, moved: true } : null));
      }
      const rect = containerRef.current.getBoundingClientRect();
      const worldX = (e.clientX - rect.left - pan.x) / zoom;
      const worldY = (e.clientY - rect.top - pan.y) / zoom;
      const x = Math.round(worldX - draggingNode.offsetX);
      const y = Math.round(worldY - draggingNode.offsetY);

      const next = nodes.map((n) =>
        n.id === draggingNode.id
          ? { id: n.id, x, y }
          : { id: n.id, x: n.x, y: n.y }
      );
      onLayoutChange(next);
      return;
    }

    if (panning) {
      const dx = e.clientX - panning.startClientX;
      const dy = e.clientY - panning.startClientY;
      if (!panning.moved && Math.hypot(dx, dy) >= 3) {
        userAdjustedViewRef.current = true;
        setPanning((prev) => (prev ? { ...prev, moved: true } : null));
      }
      setPan({
        x: Math.round(panning.originX + dx),
        y: Math.round(panning.originY + dy),
      });
    }
  }

  function handlePointerUp() {
    if (draggingNode && !draggingNode.moved) {
      setSelectedId((prev) =>
        prev === draggingNode.id ? null : draggingNode.id
      );
    } else if (panning && !panning.moved) {
      setSelectedId(null);
    }
    setDraggingNode(null);
    setPanning(null);
  }

  function renderInspector(node: VisualNode) {
    const isDrifted = driftedNodeIds?.has(node.id) ?? false;
    const binding =
      node.kind === "binding"
        ? graph.bindings.find((b) => b.id === node.id)
        : undefined;
    const assertion =
      node.kind === "assertion"
        ? graph.assertions.find((a) => a.id === node.id)
        : undefined;
    const invariant =
      node.kind === "invariant"
        ? graph.invariants.find((i) => i.id === node.id)
        : undefined;

    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3.5 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border ${COLORS[node.kind]}`}
            >
              {node.kind}
            </span>
            <span className="font-semibold text-zinc-100">{node.label}</span>
            <span className="font-mono text-[11px] text-zinc-500">
              ({node.x}, {node.y})
            </span>
          </div>
          <div className="flex items-center gap-2">
            {isDrifted && onNavigatePhase && (
              <button
                type="button"
                onClick={() => onNavigatePhase("p5")}
                className="text-[11px] px-2.5 py-1 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 hover:bg-amber-500/30"
              >
                Inspect Drift
              </button>
            )}
            {onNavigatePhase && (
              <button
                type="button"
                onClick={() => onNavigatePhase(KIND_PHASE[node.kind])}
                className="text-[11px] px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
              >
                {KIND_PHASE_LABEL[node.kind]}
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="text-zinc-500 hover:text-zinc-200 px-1"
              title="Close details"
            >
              ✕
            </button>
          </div>
        </div>

        {node.kind === "intent" && (
          <div className="space-y-1.5 text-zinc-300">
            <p className="leading-relaxed">{graph.intent?.raw ?? graph.description ?? graph.id}</p>
            <p className="text-[11px] font-mono text-zinc-500">
              {graph.bindings.length} bindings · {graph.assertions.length}{" "}
              assertions · {graph.invariants.length} invariants
            </p>
          </div>
        )}

        {binding && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-2 text-[11px] font-mono text-zinc-400">
              <span>type: {binding.type}</span>
              {binding.schema_ref && (
                <span>schema_ref: {binding.schema_ref}</span>
              )}
              <span>
                offsets: {binding.start}..{binding.end}
              </span>
            </div>
            <p className="text-zinc-200 bg-zinc-900 border border-zinc-800 rounded p-2 font-mono text-[11px]">
              {binding.definition}
            </p>
          </div>
        )}

        {assertion && (
          <div className="space-y-2">
            <p className="text-zinc-200">{assertion.scenario}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <pre className="bg-zinc-900 border border-zinc-800 rounded p-2 font-mono text-[11px] text-zinc-300 overflow-x-auto">
                input: {JSON.stringify(assertion.input, null, 2)}
              </pre>
              <pre className="bg-zinc-900 border border-zinc-800 rounded p-2 font-mono text-[11px] text-emerald-300 overflow-x-auto">
                expected: {JSON.stringify(assertion.expected, null, 2)}
              </pre>
            </div>
          </div>
        )}

        {invariant && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {invariant.when && (
                <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                  when: {invariant.when}
                </span>
              )}
              <code className="text-rose-300 bg-zinc-900 border border-zinc-800 rounded px-2 py-1 font-mono text-xs">
                {invariant.rule}
              </code>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-rose-500/15 text-rose-300">
                on_violation: {invariant.on_violation}
              </span>
              {invariant.tools && invariant.tools.length > 0 && (
                <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
                  tools: {invariant.tools.join(", ")}
                </span>
              )}
              {invariant.required && (
                <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">
                  required: true
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  const gridSize = Math.max(8, Math.round(20 * zoom));

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Bidirectional Spatial Canvas (Phase 4)
          </span>
          <p className="text-[11px] text-zinc-500">
            Drag background to pan · Scroll to zoom · Drag nodes to save layout
            · Click a node for details
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => zoomBy(-0.15)}
            className="text-xs px-2 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-zinc-600 text-zinc-300"
            title="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => {
              userAdjustedViewRef.current = true;
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="text-[11px] font-mono px-2 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-zinc-600 text-zinc-300 min-w-[48px]"
            title="Reset zoom to 100%"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.15)}
            className="text-xs px-2 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-zinc-600 text-zinc-300"
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            onClick={handleAutoLayout}
            className="text-[11px] px-2.5 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-indigo-400 text-zinc-300 ml-1"
            title="Re-arrange all nodes into a clean non-overlapping layout"
          >
            Auto-Layout
          </button>
          <button
            type="button"
            onClick={fitToView}
            className="text-[11px] px-2.5 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-indigo-400 text-zinc-300"
            title="Fit all nodes into view"
          >
            Fit
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`relative h-[460px] w-full bg-zinc-950 border border-zinc-800 rounded-lg overflow-hidden select-none touch-none overscroll-contain ${
          panning ? "cursor-grabbing" : "cursor-grab"
        }`}
        style={{
          backgroundImage: "radial-gradient(#27272a 1px, transparent 1px)",
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
      >
        <div
          className="absolute inset-0 origin-top-left"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          <svg
            className="absolute top-0 left-0 overflow-visible pointer-events-none"
            width="1"
            height="1"
          >
            {edges.map((edge, i) => {
              const a = nodeMap.get(edge.from);
              const b = nodeMap.get(edge.to);
              if (!a || !b) return null;
              return (
                <line
                  key={i}
                  x1={a.x + NODE_WIDTH}
                  y1={a.y + NODE_HEIGHT / 2}
                  x2={b.x}
                  y2={b.y + NODE_HEIGHT / 2}
                  stroke="#52525b"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                />
              );
            })}
          </svg>

          {nodes.map((n) => {
            const isDrifted = driftedNodeIds?.has(n.id) ?? false;
            const isSelected = selectedId === n.id;
            return (
              <div
                key={n.id}
                onPointerDown={(e) => handleNodePointerDown(e, n)}
                style={{ left: n.x, top: n.y, width: NODE_WIDTH }}
                className={`absolute rounded-lg border px-3 py-2 cursor-pointer active:cursor-grabbing shadow-md transition-shadow ${COLORS[n.kind]} ${
                  isSelected
                    ? "ring-2 ring-white/90 shadow-lg"
                    : isDrifted
                      ? "ring-2 ring-amber-400"
                      : ""
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="text-xs font-semibold truncate">
                    {n.label}
                  </div>
                  {isDrifted && (
                    <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-amber-400/20 text-amber-300 shrink-0">
                      DRIFT
                    </span>
                  )}
                </div>
                <div className="text-[10px] font-mono opacity-75 truncate">
                  {n.sublabel}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {selectedNode && renderInspector(selectedNode)}
    </div>
  );
}
