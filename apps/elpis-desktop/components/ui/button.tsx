import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// Colours and edges change at once (no transition): dark edges and text are gold, and switching to light must not fade
// through orange.
const buttonBase = "group/button disabled:pointer-events-none disabled:opacity-50";
const actionVariants = cva(
  [buttonBase, "inline-flex shrink-0 items-center justify-center border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[background-color,box-shadow,opacity,translate] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-(--icon-size)"],
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        cutPrimary: "primary-cut",
        outline:
          "border-(--hud-edge) bg-(--hud-face) hover:bg-[color-mix(in_oklab,var(--hud-face),var(--primary)_8%)] hover:text-foreground aria-expanded:bg-(--hud-face-hover) aria-expanded:text-foreground dark:text-primary dark:hover:text-primary",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklab,var(--secondary),var(--primary)_6%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost: "hover:bg-(--hover) hover:text-foreground aria-expanded:bg-(--hover) aria-expanded:text-foreground",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-(--hover) focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40",
        link: "rounded-none text-primary underline-offset-4 hover:underline",
      },
      size: {
        // Content buttons follow the surrounding line height (e.g. report rows).
        content: "h-auto whitespace-normal text-[length:var(--text-sm)] leading-[inherit] font-normal",
        default: "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2",
        xs: "h-6 gap-1 px-2 text-xs has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-7 gap-1 px-2.5 text-sm has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&_svg:not([class*='size-'])]:size-4",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2",
        icon: "size-8",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-4",
        "icon-sm": "size-7",
        "icon-lg": "size-9",
        logo: "h-auto w-auto p-0",
      },
    },
    // A ghost button has one colour wherever it sits (rule R5): an icon is muted until hovered, a label is in the text colour.
    compoundVariants: [
      { variant: "ghost", size: ["icon", "icon-xs", "icon-sm", "icon-lg"], class: "text-muted-foreground" },
      { variant: "ghost", size: ["default", "xs", "sm", "lg", "content"], class: "text-foreground" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ActionStyle = VariantProps<typeof actionVariants>;

// Only framed actions have corner insets. Clipping a flush text link cuts through the glyphs.
function buttonVariants({ variant, size, className }: {
  variant?: ActionStyle["variant"] | "surface";
  size?: ActionStyle["size"];
  className?: string | undefined;
} = {}) {
  if (variant === "surface") {
    return cn(buttonBase, "hud-cut focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2", className);
  }
  const frame = variant !== "link" && (size === "xs" || size === "icon-xs" ? "hud-cut hud-cut-sm" : "hud-cut");
  return cn(frame, actionVariants({ variant, size, className }));
}

function Button({
  className,
  variant = "default",
  size = "default",
  disabledReason: _disabledReason,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants> & { disabledReason?: string }) {
  const classes = buttonVariants({ variant, size });
  return (
    <ButtonPrimitive
      data-slot="button"
      data-variant={variant ?? "default"}
      data-size={variant === "surface" ? undefined : size ?? "default"}
      className={typeof className === "function" ? state => cn(classes, className(state)) : cn(classes, className)}
      {...props}
    />
  );
}

export { Button, buttonVariants };
