// What a marketer asks of the events already collected (D38): how sales are doing, where they
// come from, and where people are lost.
export * from "./channels.js";
export * from "./chat.js";
export * from "./companies.js";
export { journeys, performance, story, usual, windowOf, type Model, type Window } from "./insights.js";
export * from "./summary.js";
export { fillVisits, keepVisits, visitsAgain, workOut, type Seen } from "./visits.js";
export * from "./words.js";
export { happened, paidIn, roomy, WHEN } from "./insights.js";
export { fromFile, reportingCurrency, type Reporting } from "./currency.js";
export { sendLog, type LogEntry } from "./log.js";
