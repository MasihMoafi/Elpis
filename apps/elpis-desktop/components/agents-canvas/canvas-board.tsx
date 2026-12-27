import { useLayoutEffect, useState, type MouseEvent } from "react";
import { BoardExchange, CanvasOverlays } from "./canvas-overlays";
import type { CanvasController } from "./use-canvas-controller";
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, getViewportForBounds } from "@xyflow/react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IsoBoard } from "@/components/agents-iso";
import { CanvasTextEdit } from "@/components/canvas-text-edit";
import { insidePolygon } from "@/lib/canvas-editing";
import { FATHER, MOTHER, waits, checkOf, type CanvasEdge } from "@/lib/canvas";
import { FIT, OVERVIEW } from "./constants";
import { NODE_TYPES } from "./nodes";
import { EDGE_TYPES, KeepSpeakersVisible } from "./edges";
import { CommandBar } from "./command-bar";
import { CanvasMenu } from "./menu";
import { AgentDashboard } from "./dashboard";

export function CanvasBoard({ view, fitPlan }: { view: CanvasController; fitPlan: boolean }) {
  const { setMenu, adding, menu, menuView, dashboard, flowEdit, undoLoad } = view;
  // Keep the selected card's Add button inside the board without resetting the zoom.
  const { board, flow, iso, panelOpen, nodeDrag, boxDrag } = view;
  const { flowStore } = view;
  // Follow a fitted plan across resizes. A hand-positioned viewport belongs to the user.
  useLayoutEffect(() => {
    if (!fitPlan || iso || panelOpen) return;
    return flowStore.subscribe((next, prev) => {
      if (next.width === prev.width && next.height === prev.height) return;
      if (!next.width || !next.height || !prev.width || !prev.height || nodeDrag.current || boxDrag.current) return;
      const cards = flow.getNodes();
      if (!cards.length) return;
      const bounds = flow.getNodesBounds(cards);
      const [x, y, zoom] = prev.transform;
      for (const { padding, maxZoom } of [FIT, OVERVIEW]) {
        const fit = (width: number, height: number) =>
          getViewportForBounds(bounds, width, height, FIT.minZoom, maxZoom, padding);
        const old = fit(prev.width, prev.height);
        if (Math.abs(old.x - x) > 1 || Math.abs(old.y - y) > 1 || Math.abs(old.zoom - zoom) > 0.001) continue;
        void flow.setViewport(fit(next.width, next.height));
        break;
      }
    });
  }, [fitPlan, iso, panelOpen, flowStore, flow, nodeDrag, boxDrag]);
  const agentId = view.selected?.id;
  type Wire = Pick<CanvasEdge, "id" | "source" | "target">;
  const [picked, pick] = useState<{ edge: Wire; run: string }>();
  const wire = picked && picked.run === view.run?.graphId ? picked.edge : undefined;
  const chat = (id: string) => id === MOTHER ? view.run?.rootThreadId : view.states[id]?.chat;
  const from = wire && chat(wire.source), to = wire && chat(wire.target);
  function openWire(event: MouseEvent, edge: Wire) {
    if (edge.source !== MOTHER && edge.source !== FATHER) view.setSelection([edge.id]);
    if (!event.shiftKey && view.run && chat(edge.source) && chat(edge.target)) {
      event.stopPropagation();
      view.setFlowEdit(null);
      setMenu(null);
      pick({ edge, run: view.run.graphId });
    } else {
      pick(undefined);
      view.editFlow(event, edge);
    }
  }
  useLayoutEffect(() => {
    if (!board.current || !panelOpen || !agentId || iso || nodeDrag.current || boxDrag.current) return;
    const add = board.current.querySelector(`.react-flow__node[data-id="${CSS.escape(agentId)}"] [data-side="right"]`);
    if (!add) return;
    const overflow = add.getBoundingClientRect().right + 8 - board.current.getBoundingClientRect().right;
    if (overflow <= 0) return;
    const viewport = flow.getViewport();
    void flow.setViewport({ ...viewport, x: viewport.x - overflow });
  }, [board, flow, iso, panelOpen, agentId, nodeDrag, boxDrag]);
  return (
    <div
      className="canvas-board"
      ref={view.board}
      data-tool={view.lasso ? "lasso" : undefined}
      onContextMenuCapture={event => {
        if (view.suppressContext.current || event.ctrlKey) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerDownCapture={event => {
        const target = event.target;
        if (
          !event.isPrimary ||
          !(target instanceof Element) ||
          target.closest(
            "input, textarea, button, [role='dialog'], [role='menu'], .react-flow__controls, .react-flow__minimap, .iso-hud, .canvas-telemetry, .canvas-log-panel, .canvas-toolbar",
          )
        )
          return;
        if (event.button === 2 && (event.ctrlKey || event.metaKey)) {
          view.suppressContext.current = true;
          view.cutter.current = { points: [{ x: event.clientX, y: event.clientY }], ids: new Set() };
          view.setStroke(view.cutter.current.points);
          setMenu(null);
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.button !== 0) return;
        const empty =
          target.matches(".react-flow__pane") ||
          (target.closest(".iso-board") &&
            !target.closest(
              ".iso-node, .iso-port, .iso-label, .iso-link, .iso-hud, .iso-flow-label, .canvas-frame-title, .canvas-note",
            ));
        if (!empty) return;
        view.boxDrag.current = {
          x: event.clientX,
          y: event.clientY,
          previous: [...view.selection],
          panelOpen: view.panelOpen,
          base: event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ? [...view.selection] : [],
          subtract: event.altKey,
          moved: false,
          lasso: view.lasso,
          points: [{ x: event.clientX, y: event.clientY }],
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}
      onPointerMove={event => {
        view.pointer.current = { x: event.clientX, y: event.clientY };
        const cut = view.cutter.current;
        if (cut?.cancelled) return;
        if (cut) {
          const point = { x: event.clientX, y: event.clientY };
          view.cutCrossed(cut.points.at(-1)!, point);
          cut.points = [...cut.points, point];
          view.setStroke(cut.points);
          return;
        }
        const start = view.boxDrag.current;
        if (!start || (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5)) return;
        start.moved = true;
        const bounds = event.currentTarget.getBoundingClientRect(),
          left = Math.min(start.x, event.clientX),
          top = Math.min(start.y, event.clientY),
          right = Math.max(start.x, event.clientX),
          bottom = Math.max(start.y, event.clientY),
          crossing = event.clientX < start.x;
        if (start.lasso) {
          start.points = [...start.points, { x: event.clientX, y: event.clientY }];
          view.setStroke(start.points);
        } else
          view.setSelectionBox({
            x: left - bounds.left,
            y: top - bounds.top,
            width: right - left,
            height: bottom - top,
            crossing,
          });
        const picked = [
          ...event.currentTarget.querySelectorAll<HTMLElement | SVGGElement>(
            ".react-flow__node:not(.react-flow__node-father):not(.react-flow__node-frame), .iso-node:not([data-kind='father']), .iso-note",
          ),
        ]
          .filter(node => {
            const box = node.getBoundingClientRect();
            return start.lasso
              ? insidePolygon({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, start.points)
              : crossing
                ? box.left <= right && box.right >= left && box.top <= bottom && box.bottom >= top
                : box.left >= left && box.right <= right && box.top >= top && box.bottom <= bottom;
          })
          .map(node => node.dataset.id!);
        view.setSelection(
          start.subtract ? start.base.filter(id => !picked.includes(id)) : [...new Set([...start.base, ...picked])],
        );
      }}
      onPointerUp={event => {
        const cut = view.cutter.current;
        if (cut) {
          view.cutter.current = null;
          view.setStroke(null);
          if (!cut.cancelled && cut.ids.size) {
            view.checkpoint();
            view.setGraph(current => ({ ...current, edges: current.edges.filter(edge => !cut.ids.has(edge.id)) }));
          }
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
          setTimeout(() => {
            view.suppressContext.current = false;
          }, 300);
          return;
        }
        const start = view.boxDrag.current;
        if (!start) return;
        view.boxDrag.current = null;
        view.setSelectionBox(null);
        view.setStroke(null);
        view.setLasso(false);
        if (!start.moved) {
          view.setSelection(start.base);
          setMenu(null);
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        if (view.boxDrag.current) view.setSelection(view.boxDrag.current.previous);
        view.boxDrag.current = null;
        view.cutter.current = null;
        view.setSelectionBox(null);
        view.setStroke(null);
        view.setLasso(false);
        view.suppressContext.current = false;
      }}
      onLostPointerCapture={() => {
        view.boxDrag.current = null;
        view.cutter.current = null;
        view.setSelectionBox(null);
        view.setStroke(null);
      }}
      // A double-click on empty board, whichever layer React Flow put under the pointer, creates an agent there.
      onDoubleClick={event => {
        const target = event.target as Element;
        if (
          (target === event.currentTarget || target.closest(".react-flow")) &&
          !target.closest(
            ".react-flow__node, .react-flow__edge, .react-flow__panel, .react-flow__controls, .react-flow__minimap",
          )
        )
          view.addAgent({ x: event.clientX, y: event.clientY });
      }}
    >
      {view.iso ? (
        <IsoBoard
          workflowIdentity={view.identity}
          graph={view.graph}
          father={view.split.father}
          states={view.states}
          selected={view.selection}
          onSelect={view.setSelection}
          onMotherChat={view.openMotherChat}
          onOpen={view.setDashboardId}
          onRename={view.renameAgent}
          onWireClick={openWire}
          dark={view.dark}
          controller={view.isoController}
          modelLabel={view.modelLabel}
          canConnect={view.validConnection}
          inserting={view.insertWire}
          onReconnect={(edge, source, target) => {
            view.connectionCancelled.current = false;
            view.reconnect(edge, source, target);
          }}
          renamingFrame={view.renamingFrame}
          onFrameName={(id, title) => {
            if (title) {
              view.checkpoint();
              view.setGraph(current => ({
                ...current,
                frames: current.frames?.map(frame => (frame.id === id ? { ...frame, title } : frame)),
              }));
            }
            view.setRenamingFrame(null);
            view.focusBoard();
          }}
          onNoteText={view.setText}
          onMoveStart={view.beginDrag}
          onMove={view.moveIso}
          onMoveEnd={(shift, cancel) => {
            if (cancel && view.nodeDrag.current) view.nodeDrag.current.cancelled = true;
            view.finishDrag(shift);
          }}
          onMovePreview={id =>
            view.setInsertWire(view.nodeDrag.current?.extract ? null : (view.insertionAt(id)?.id ?? null))
          }
          onConnect={view.connect}
          onAdd={(at, id, end) =>
            view.addAgent(at, id ? { id, as: end === "source" ? "target" : "source" } : undefined)
          }
          onCommand={(at, id, end) => view.openAdder(at, { id, as: end === "source" ? "target" : "source" })}
          onNodeMenu={(event, id) => {
            const node = view.nodes.find(node => node.id === id);
            if (node) view.onNodeContextMenu(event, node);
          }}
          onBoardMenu={view.onPaneContextMenu}
          onWireMenu={view.onEdgeClick}
        />
      ) : (
        <ReactFlow
          tabIndex={0}
          aria-label="Workflow board"
          nodes={view.nodes}
          edges={view.edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={view.onNodesChange}
          onEdgesChange={view.onEdgesChange}
          onConnect={({ source, target }) => {
            if (!view.connectionCancelled.current)
              view.connect(source, target, view.alongsideDrag.current ? "alongside" : undefined);
          }}
          onConnectEnd={view.onConnectEnd}
          onConnectStart={event => {
            view.connectionCancelled.current = false;
            view.alongsideDrag.current = "altKey" in event && event.altKey;
            const spot = "touches" in event ? event.touches[0] : event;
            view.connectFrom.current = spot ? { x: spot.clientX, y: spot.clientY } : null;
          }}
          connectOnClick={false}
          onNodeDoubleClick={(_, node) => {
            if (node.type === "agent") view.setDashboardId(node.id);
          }}
          onEdgeClick={openWire}
          onEdgeContextMenu={(event, edge) => {
            event.preventDefault();
            view.onEdgeClick(event, edge);
          }}
          onNodeContextMenu={view.onNodeContextMenu}
          onPaneContextMenu={view.onPaneContextMenu}
          multiSelectionKeyCode={["Shift", "Control", "Meta"]}
          nodeDragThreshold={5}
          nodeClickDistance={5}
          paneClickDistance={5}
          selectionKeyCode={null}
          panOnDrag={[1]}
          panActivationKeyCode={null}
          panOnScroll
          zoomOnScroll={false}
          zoomActivationKeyCode={["Control", "Meta"]}
          snapToGrid
          snapGrid={[20, 20]}
          connectionRadius={32}
          onNodeClick={view.onNodeClick}
          onNodeDragStart={(event, node) => view.beginDrag(node.id, event.altKey)}
          onNodeDrag={(_, node) =>
            view.setInsertWire(view.nodeDrag.current?.extract ? null : (view.insertionAt(node.id)?.id ?? null))
          }
          onNodeDragStop={(event, _, moved) => view.finishDrag(event.shiftKey, moved)}
          onReconnectStart={(_, edge) => {
            view.connectionCancelled.current = false;
            view.reconnecting.current = edge.id;
          }}
          onReconnect={(edge, connection) => view.reconnect(edge as CanvasEdge, connection.source, connection.target)}
          onReconnectEnd={() => {
            view.reconnecting.current = null;
          }}
          isValidConnection={connection =>
            view.validConnection(
              connection.source,
              connection.target,
              view.reconnecting.current,
              view.alongsideDrag.current ||
                view.graph.edges.find(edge => edge.id === view.reconnecting.current)?.kind === "alongside",
            )
          }
          disableKeyboardA11y
          onPaneClick={() => { pick(undefined); view.setSelection([]); setMenu(null); }}
          deleteKeyCode={null}
          zoomOnDoubleClick={false}
          colorMode={view.dark ? "dark" : "light"}
          fitView
          fitViewOptions={FIT}
          minZoom={FIT.minZoom}
          proOptions={{ hideAttribution: true }}
        >
          {wire && <KeepSpeakersVisible source={wire.source} target={wire.target} />}
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} />
          <Controls showInteractive={false} fitViewOptions={OVERVIEW} />
          {view.minimap && <MiniMap pannable zoomable className="canvas-minimap" style={{ width: 150, height: 100 }} />}
        </ReactFlow>
      )}
      {view.stroke && (
        <svg className="canvas-stroke" aria-hidden="true">
          <polyline
            data-tool={view.cutter.current ? "cut" : "lasso"}
            points={view.stroke
              .map(point => {
                const box = view.board.current!.getBoundingClientRect();
                return `${point.x - box.left},${point.y - box.top}`;
              })
              .join(" ")}
          />
        </svg>
      )}
      {view.lasso && (
        <span className="canvas-gesture-hint" role="status">
          Lasso · drag to select · Shift adds · Alt subtracts · Esc cancels
        </span>
      )}
      {view.insertWire && (
        <span className="canvas-gesture-hint" role="status">
          Shift-drop to insert on the highlighted wire · Esc cancels
        </span>
      )}
      {view.selectionBox && (
        <div
          aria-hidden="true"
          className={`canvas-selection absolute pointer-events-none z-10 border ${view.selectionBox.crossing ? "border-dashed border-success bg-success/12" : "border-solid border-primary bg-primary/10"}`}
          style={{
            left: view.selectionBox.x,
            top: view.selectionBox.y,
            width: view.selectionBox.width,
            height: view.selectionBox.height,
          }}
        />
      )}
      {wire && from && to && <BoardExchange key={JSON.stringify([wire.id, from, to])}
        edge={wire} from={from} to={to} view={view} close={() => { pick(undefined); view.focusBoard(); }} />}
      <CanvasOverlays view={view} />
      {adding && (
        <CommandBar
          adding={adding}
          room={view.room}
          limit={view.limit}
          catalog={view.catalog}
          providers={view.providers}
          onClose={() => view.setAdding(null)}
          onAgents={command => {
            view.checkpoint();
            view.addAgents(
              Math.max(1, command.count ?? 1),
              {
                model: command.model?.model ?? null,
                provider: command.model?.provider ?? null,
                effort: command.effort,
              },
              adding,
              command.tasks,
            );
            view.setAdding(null);
          }}
          onNote={text => {
            view.checkpoint();
            view.addNote(adding.at, text);
            view.setAdding(null);
          }}
          onAsk={text => {
            view.setAdding(null);
            void view.letElpis(text);
          }}
        />
      )}
      {menu && (view => <CanvasMenu at={menu} {...view} onClose={() => setMenu(null)} />)(menuView(menu))}
      {dashboard && (
        <AgentDashboard
          node={dashboard}
          own={view.own.get(dashboard.id) ?? ""}
          status={view.states[dashboard.id]?.status ?? "idle"}
          check={view.states[checkOf(dashboard.id)]?.status ?? "idle"}
          clash={view.clashes[dashboard.id]}
          chat={view.states[dashboard.id]?.chat ?? null}
          modelLabel={view.modelLabel(dashboard.data)}
          ready={view.ready}
          waitsFor={view.inputsNeeded(dashboard.id)}
          feeds={view.graph.edges
            .filter(edge => waits(edge) && edge.source === dashboard.id)
            .map(edge => view.titleOf(edge.target))}
          onOpenChat={view.onOpenChat}
          onSettings={() => {
            view.setSelection([dashboard.id]);
            view.setDashboardId(null);
          }}
          onClose={() => view.setDashboardId(null)}
        />
      )}
      {flowEdit && (
        <div className="canvas-flow-edit" style={{ left: flowEdit.left, top: flowEdit.top }}>
          <CanvasTextEdit
            key={flowEdit.edge.id}
            label="Flow label"
            maxLength={60}
            value={
              flowEdit.edge.source === MOTHER
                ? (view.graph.motherFlow ?? "")
                : (view.graph.edges.find(edge => edge.id === flowEdit.edge.id)?.label ?? "")
            }
            onSave={view.saveFlow}
            onCancel={() => view.setFlowEdit(null)}
          />
        </div>
      )}
      {view.deleted && (
        <p className="canvas-notice" data-tone="info" role="status">
          <span title={`Deleted ${view.deleted}`}>Deleted {view.deleted} ·</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              view.undo();
              view.board.current?.querySelector<HTMLElement>(".iso-board, .react-flow")?.focus();
            }}
          >
            Undo
          </Button>
        </p>
      )}
      {view.planning && !view.deleted && (
        <p className="canvas-notice" data-tone="info" role="status">
          Elpis is on it: {view.planning.length > 60 ? `${view.planning.slice(0, 60)}…` : view.planning}
        </p>
      )}
      {undoLoad && !view.notice && !view.planning && !view.deleted && (
        <p className="canvas-notice" data-tone="info" role="status">
          Loaded {undoLoad.loaded}.
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              view.setGraph(undoLoad.previous);
              view.setUndoLoad(null);
              setTimeout(() => void view.flow.fitView({ ...FIT, duration: 250 }), 60);
            }}
          >
            Undo
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => view.setUndoLoad(null)}>
            <X size={13} />
          </Button>
        </p>
      )}
    </div>
  );
}
