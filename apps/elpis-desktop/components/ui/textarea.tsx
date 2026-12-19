import * as React from "react";
import { cn } from "@/lib/utils";

type TextareaProps = React.ComponentProps<"textarea"> & { variant?: "default" | "code" | "inline" };

function Textarea({ className, rows = 1, variant = "default", ...props }: TextareaProps) {
  return (
    <textarea
      data-slot="textarea"
      rows={rows}
      data-variant={variant}
      className={cn(
        variant === "inline" ? "inline-field" :
        // Code is laid over a matching highlight layer. Only the editor viewport can size it.
        variant === "code"
          ? "field-sizing-fixed resize-none font-mono disabled:cursor-not-allowed disabled:opacity-50"
          : "flex field-sizing-content min-h-16 w-full hud-cut border border-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
