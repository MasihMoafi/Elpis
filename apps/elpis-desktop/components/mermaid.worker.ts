import { renderMermaidSVG } from "beautiful-mermaid";

// ELK otherwise takes over this worker's message loop. Select its bundled
// in-process layout here. The renderer also saves and reassigns self.
Object.defineProperties(globalThis, {
  document: { value: null, configurable: true },
  self: { value: globalThis, configurable: true, writable: true },
});

export type DiagramRequest = { source: string; bg: string; fg: string; accent: string };

onmessage = ({ data }: MessageEvent<DiagramRequest>) => {
  const { source, bg, fg, accent } = data;
  try {
    const svg = renderMermaidSVG(source, { bg, fg, accent, padding: 18, font: "system-ui" });
    // Keep typography offline. The result is displayed only as a non-interactive image.
    postMessage(svg.replace(/@import\s+url\([^)]*\);/gi, ""));
  } catch {
    postMessage(null);
  }
};
