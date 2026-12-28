// The standalone Trajectory bundle has no desktop stylesheet. Pass resolved values
// so e.g. a serif choice and a custom palette need no copy of their definitions.
const reportTokens = [
  "report-title", "report-text",
  "canvas", "ink", "background", "foreground", "card", "sidebar", "recessed", "muted", "muted-foreground",
  "subtle-foreground", "secondary", "context", "primary-foreground", "interface-size",
  "primary", "accent-text", "border", "hairline", "hover", "selected", "destructive", "success", "warning",
  "scroll-ink", "scroll-thumb-hover", "shadow-xl", "ui-font", "mono", "code-size", "text-xs", "text-sm", "text-base",
  "cut-sm", "cut", "cut-lg", "corner-radius-sm", "corner-radius", "corner-radius-lg", "corner-shape", "ease",
];
const appearanceAttributes = ["data-accent", "data-corners", "data-custom-palette"];

export function followReportAppearance(report: Document) {
  // frameElement is null for standalone windows and cross-origin hosts.
  const owner = report.defaultView?.frameElement?.ownerDocument;
  const host = owner?.defaultView;
  if (!owner || !host) return;
  const source = owner.documentElement;
  const root = report.documentElement;
  const sync = () => {
    const styles = host.getComputedStyle(source);
    root.classList.toggle("dark", source.classList.contains("dark"));
    for (const attr of appearanceAttributes) {
      const value = source.getAttribute(attr);
      if (value === null) root.removeAttribute(attr);
      else root.setAttribute(attr, value);
    }
    // Only appearance values cross the frame boundary. Leave document-specific
    // styles alone, including any inline styles belonging to the report itself.
    root.style.fontSize = styles.fontSize;
    for (const name of reportTokens) root.style.setProperty("--" + name, styles.getPropertyValue("--" + name));
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(source, { attributes: true, attributeFilter: ["class", "style", ...appearanceAttributes] });
  return () => observer.disconnect();
}
