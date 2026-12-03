import { z } from "zod";

import { instrumentSchema, windowKindSchema } from "@/src/shared/contracts";

export const windowPositionSchema = z
  .object({
    x: z.number().int().nonnegative(),
    y: z.number().int().nonnegative(),
  })
  .readonly();

export const windowSizeSchema = z
  .object({
    width: z.number().int().min(200),
    height: z.number().int().min(150),
  })
  .readonly();

export const workspaceInstrumentSchema = instrumentSchema;

export const workspaceWindowSchema = z
  .object({
    id: z.string().min(1),
    kind: windowKindSchema,
    instrument: workspaceInstrumentSchema,
    position: windowPositionSchema,
    size: windowSizeSchema.optional(),
    zIndex: z.number().int().nonnegative(),
    isMinimized: z.boolean().optional(),
  })
  .readonly();

export const workspaceRecordSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().optional(),
    windows: z.array(workspaceWindowSchema).readonly(),
  })
  .readonly();

export const workspaceStorageSchema = z
  .object({
    version: z.literal(1),
    activeWorkspaceId: z.string().min(1),
    workspaces: z.array(workspaceRecordSchema).min(1).readonly(),
  })
  .readonly();
