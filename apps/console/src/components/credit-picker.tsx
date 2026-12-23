import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Model } from "@/lib/insights";

export function CreditPicker({ model, onChange }: { model: Model; onChange: (m: Model) => void }) {
  return (
    <Tabs value={model} onValueChange={(v) => onChange(v as Model)}>
      <TabsList aria-label="Which visit gets the credit">
        <TabsTrigger value="last">Last visit</TabsTrigger>
        <TabsTrigger value="first">First visit</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
