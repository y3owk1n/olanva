import type { z } from "zod";
import { ApiError } from "./context.js";

export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "the body must be JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success)
    throw new ApiError(
      400,
      "the request is not valid",
      r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  return r.data;
}
