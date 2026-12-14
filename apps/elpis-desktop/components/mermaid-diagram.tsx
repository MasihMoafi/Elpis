"use client";

import { useEffect, useRef, useState } from "react";
import { ReplyableImage } from "@/components/image-reply";
import type { DiagramRequest } from "@/components/mermaid.worker";

/** Layout is isolated from the composer and only requested near the viewport. */
export function MermaidDiagram({ source }: { source: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ source: string; url: string | null }>();
  const url = result?.source === source ? result.url : undefined;
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      clearTimeout(timer);
      worker?.terminate();
      worker = undefined;
    };
    const finish = (svg: string | null) => {
      stop();
      setResult({ source, url: svg ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg) : null });
    };
    function render() {
      if (!source.trim() || source.length > 32000 || source.split("\n").length > 512) return finish(null);
      const style = getComputedStyle(document.documentElement);
      const color = (key: string) => style.getPropertyValue(key).trim();
      try {
        const job = new Worker(new URL("./mermaid.worker.ts", import.meta.url));
        worker = job;
        job.onmessage = ({ data }: MessageEvent<string | null>) => { if (worker === job) finish(data); };
        job.onerror = event => {
          event.preventDefault();
          if (worker === job) finish(null);
        };
        timer = setTimeout(() => finish(null), 5000);
        job.postMessage({ source, bg: color("--canvas"), fg: color("--foreground"), accent: color("--primary") } satisfies DiagramRequest);
      } catch {
        finish(null);
      }
    }
    const schedule = () => {
      stop();
      timer = setTimeout(render, 160);
    };
    const theme = new MutationObserver(schedule);
    const visible = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      visible.disconnect();
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      schedule();
    }, { rootMargin: "240px" });
    visible.observe(element);
    return () => { visible.disconnect(); theme.disconnect(); stop(); };
  }, [source]);
  return (
    <div ref={host} className="mermaid-preview">
      {url ? (
        <ReplyableImage src={url} name="Mermaid diagram" diagram>
          <img src={url} alt="Mermaid diagram" onError={() => setResult({ source, url: null })} />
        </ReplyableImage>
      ) : url === null ? (
        <>
          <p role="status" className="text-sm text-muted-foreground">Couldn’t draw this diagram. Source shown below.</p>
          <pre><code>{source}</code></pre>
        </>
      ) : <span className="text-sm text-muted-foreground">Drawing diagram…</span>}
    </div>
  );
}
