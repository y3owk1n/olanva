// This tab's tagger session (B163, B167): the link's token until it is swapped, then the secret.
export const TAGGER_KEY = "fw_tagger";
export type Stored = { token: string } | { secret: string; exp: string };
