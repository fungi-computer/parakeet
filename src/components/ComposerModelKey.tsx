import type { BrainLevel } from "@fungi.computer/shiitake/model-list";
import { forwardRef } from "react";
import { ChevronDown } from "lucide-react";
import {
  KeycapButton,
  type KeycapButtonProps,
} from "@fungi.computer/caps/components/keycap";
import { cn } from "@fungi.computer/caps/lib/cn";
import { BrainMark } from "./ModelMarks.js";

/** A model label on the shared native key; callers own selection and menus. */
export type ComposerModelKeyProps = Omit<
  KeycapButtonProps,
  "icon" | "readout" | "label"
> & {
  /** Friendly catalog name, or the real model identity when no name is known. */
  label: string;
  /** The model's brain, drawn still before its name; absent draws none. */
  brain?: BrainLevel | undefined;
};

/** The same model face and chevron in chat and generation composers. */
export const ComposerModelKey = forwardRef<
  HTMLButtonElement,
  ComposerModelKeyProps
>(function ComposerModelKey({ brain, className, label, ...props }, ref) {
  return (
    <KeycapButton
      {...props}
      ref={ref}
      className={cn("parakeet-composer-model-key", className)}
      label={label}
      icon={brain === undefined ? undefined : <BrainMark level={brain} />}
      readout={
        <ChevronDown
          aria-hidden="true"
          className="size-[var(--stipe-icon-size-sm)] shrink-0"
        />
      }
    />
  );
});
