import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// shadcn/ui Base Nova bubble, with the surface and corners supplied by the chat theme.
export function Bubble({ align = "start", className, ...props }: ComponentProps<"div"> & { align?: "start" | "end" }) {
  return (
    <div
      data-slot="bubble"
      data-align={align}
      className={cn("flex w-fit max-w-[80%] min-w-0 flex-col gap-1 wrap-break-word data-[align=end]:self-end", className)}
      {...props}
    />
  );
}
