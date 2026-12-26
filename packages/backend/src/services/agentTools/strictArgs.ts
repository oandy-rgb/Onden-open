import { z } from "zod";

// A tool's arguments refuse a field the tool does not take, so a misspelt name is told to the caller and never dropped
// while the rest of the call goes through. zod's `z.object` drops it; the registry passes every tool's schema through here,
// so no tool (a module's included) has to say so itself.

const notTaken = (taken: string[]): z.core.$ZodErrorMap => (issue) => issue.code === "unrecognized_keys"
  ? `Unrecognized field ${issue.keys.map((key) => `"${key}"`).join(", ")}. `
    + (taken.length ? `The fields here are: ${taken.join(", ")}. Remove it or rename it to one of them.` : "It takes no fields: remove it.")
  : undefined;

/** `schema` with its objects refusing unknown fields: the object itself and those reached through properties, list items and
 *  optional / nullable / default wrappers. Other wrappers (union, tuple, lazy, pipe, a record's values) are returned as
 *  they are; the registry's test walks every tool's JSON schema, so an object left open behind one of them fails there.
 *  Refinements and field descriptions stay. */
export function strictArgs(schema: z.ZodType): z.ZodType {
  /** The same schema (its checks and description too) with part of its definition replaced. */
  const remade = (change: object) => schema.clone({ ...schema.def, ...change } as typeof schema.def, { parent: true });
  if (schema instanceof z.ZodObject) {
    const shape = Object.fromEntries(Object.entries(schema.shape).map(([key, value]) => [key, strictArgs(value as z.ZodType)]));
    return remade({ shape, catchall: z.never(), error: notTaken(Object.keys(shape)) });
  }
  if (schema instanceof z.ZodArray) return remade({ element: strictArgs(schema.element as z.ZodType) });
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    return remade({ innerType: strictArgs(schema.def.innerType as z.ZodType) });
  }
  return schema;
}
