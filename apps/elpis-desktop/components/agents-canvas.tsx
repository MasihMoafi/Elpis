"use client";

import dynamic from "next/dynamic";
import "@/components/agents-canvas.css";
import "@xyflow/react/dist/style.css";

// Board and Map share their node styles. Either can be the first view opened.
export const AgentsCanvas = dynamic(() => import("./agents-canvas/canvas").then(m => m.AgentsCanvas), { ssr: false });
export const SessionsMap = dynamic(() => import("@/components/sessions-map/sessions-map").then(m => m.SessionsMap), { ssr: false });
