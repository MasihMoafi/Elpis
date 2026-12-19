"use client";

// Adapted from shadcn/ui Base Nova Switch (MIT): https://ui.shadcn.com/r/styles/base-nova/switch.json

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "@/lib/utils";

function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        // The two equal cells define both the thumb diameter and its travel, independent of the text size.
        "peer relative inline-grid shrink-0 grid-cols-2 items-center rounded-full p-[2px] data-[size=default]:w-[32px] data-[size=sm]:w-[24px]",
        "after:absolute after:-inset-x-[4px] after:-inset-y-[5px] transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)]",
        "data-unchecked:bg-[color-mix(in_oklab,var(--muted-foreground)_80%,var(--background))]",
        "data-checked:bg-primary data-checked:inset-ring data-checked:inset-ring-[color:var(--accent-text)]",
        "aria-invalid:ring-2 aria-invalid:ring-destructive/50 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
      // An explicit name must not also read a wrapping label containing this switch.
      aria-labelledby={props["aria-labelledby"] ?? (props["aria-label"] ? "" : undefined)}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block aspect-square w-full rounded-full bg-background transition-transform motion-reduce:transition-none data-checked:translate-x-full rtl:data-checked:-translate-x-full data-checked:bg-primary-foreground"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
