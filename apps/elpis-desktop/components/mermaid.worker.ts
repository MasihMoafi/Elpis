import { renderMermaidSVG } from "beautiful-mermaid";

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
