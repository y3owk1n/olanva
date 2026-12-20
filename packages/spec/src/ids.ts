import { v7 as uuidv7 } from "uuid";

// Event ids are UUIDv7, so they sort by time (D8).
export function newEventId(): string {
  return uuidv7();
}
