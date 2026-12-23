import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";

// Saves on blur. Shows the saved value, unless someone is typing in it.
export function SavedInput({
  saved,
  onSave,
  ...props
}: { saved: string; onSave: (text: string) => void } & Omit<
  ComponentProps<typeof Input>,
  "value" | "onChange" | "onFocus" | "onBlur"
>) {
  const [text, setText] = useState(saved);
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setText(saved);
  }, [saved]);
  return (
    <Input
      {...props}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onFocus={() => (typing.current = true)}
      onBlur={() => {
        typing.current = false;
        onSave(text);
      }}
    />
  );
}
