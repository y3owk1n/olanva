import { Choice } from "@/components/choice";
import type { Model } from "@/lib/insights";

export function CreditPicker({ model, onChange }: { model: Model; onChange: (m: Model) => void }) {
  return (
    <Choice
      label="Which visit gets the credit"
      options={[
        ["last", "Last visit"],
        ["first", "First visit"],
      ]}
      value={model}
      onChange={onChange}
    />
  );
}
