"use client";

import { Slider as SliderPrimitive } from "@base-ui/react/slider";

import { cn } from "@/lib/utils";

type SliderProps = {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onValueChange: (value: number) => void;
  onValueCommitted?: (value: number) => void;
  "aria-label": string;
  "aria-valuetext"?: string;
  disabled?: boolean;
  className?: string;
};

function Slider({ className, "aria-label": label, "aria-valuetext": valueText, ...props }: SliderProps) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      thumbAlignment="edge-client-only"
      className={cn("w-full min-w-0 data-disabled:opacity-50", className)}
      {...props}
    >
      <SliderPrimitive.Control
        data-slot="slider-control"
        className="relative flex h-(--control-h) w-full touch-none items-center select-none data-disabled:cursor-not-allowed"
      >
        <SliderPrimitive.Track data-slot="slider-track" className="h-1 w-full bg-muted-foreground/30">
          <SliderPrimitive.Indicator data-slot="slider-range" className="h-full bg-primary" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          aria-label={label}
          aria-valuetext={valueText}
          className="size-4 rounded-full border-2 border-primary bg-background has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50"
        />
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
