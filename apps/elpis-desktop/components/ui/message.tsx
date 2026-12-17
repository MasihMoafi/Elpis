import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// shadcn/ui Message. The avatar belongs to the row, so neither prose nor its
// footer can wrap underneath it. Bubble owns the visible message surface.
export function Message({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="message" className={cn("grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-end gap-x-3", className)} {...props} />;
}

export function MessageAvatar({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="message-avatar" className={cn("col-start-1 row-start-1 self-end empty:hidden", className)} {...props} />;
}

export function MessageContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="message-content" className={cn("col-start-2 row-start-1 min-w-0", className)} {...props} />;
}

export function MessageFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="message-footer" className={cn("col-start-2 row-start-2 min-w-0", className)} {...props} />;
}
