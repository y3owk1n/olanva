// Passed into the router, runner and API so tests move time instead of sleeping.
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();
