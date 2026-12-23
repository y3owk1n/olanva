// The parts of a workspace's config, as its schema has them, by the names the console uses.
import type {
  Audience,
  AudienceRule,
  CodelessRule,
  Condition,
  Config,
  DestinationConfig,
  EventRule,
  FieldRule,
  JsonSchema as PlanSchema,
  PlanEntry,
  TraitQuery,
} from "@olanva/config";

export type { Audience, AudienceRule, CodelessRule, Condition, Config, FieldRule, PlanEntry, TraitQuery };
export type { Left as SetupLeft, Setup, SetupPart } from "@olanva/config";
export type Destination = DestinationConfig;
export type Rule = EventRule;
export type Path = "server" | "browser" | "both";
export type Scalar = string | number | boolean;
export type Transform = NonNullable<FieldRule["transforms"]>[number];
// What one detail of an event should be.
export type PropertySchema = PlanSchema;
export type Kind = Extract<PlanSchema["type"], string>;
export type Trigger = CodelessRule["trigger"];
export type UrlMatch = Extract<Trigger, { on: "page" }>["url"];
export type Extractor = CodelessRule["properties"][string];
export type EventCondition = Extract<AudienceRule, { event: string }>;
export type TraitCondition = Extract<AudienceRule, { trait: string }>;
export type TraitOp = TraitCondition["op"];
