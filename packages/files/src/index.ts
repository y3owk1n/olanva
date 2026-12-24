// What a person brings in as a file: customers, sales and what ads cost.
export { BASES, importSpec, readingOf, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
export {
  channelOfAds,
  costSpec,
  PLATFORMS,
  readCosts,
  spread,
  type CostFile,
  type CostRole,
  type CostRow,
  type CostSpec,
} from "./costs.js";
export { commaOf, namesOf, parseCsv } from "./table.js";
export { amountOf, dayOrderOf, decimalOf, momentOf, type DayOrder } from "./reading.js";
