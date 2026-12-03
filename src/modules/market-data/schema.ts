import { z } from "zod";

import { marketChannelSchema, timeframeSchema } from "@/src/shared/contracts";

export { marketChannelSchema };

export const marketTopicSchema = z
  .object({
    symbol: z.string().trim().min(1),
    channel: marketChannelSchema,
    timeframe: timeframeSchema.optional(),
  })
  .readonly();
