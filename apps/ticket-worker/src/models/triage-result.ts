import { z } from "zod";

export const TriageResultSchema = z.object({
    category: z.enum([
        "property_damage",
        "vehicle_damage",
        "payment",
        "policy_question",
        "claim_status",
        "other"
    ]),
    priority: z.enum(["low", "medium", "high"]),
    policyNumber: z.string().nullable(),
    department: z.string(),
    summary: z.string(),
    nextAction: z.string(),
    humanReviewRequired: z.boolean()
}).strict();

export type TriageResult = z.infer<
    typeof TriageResultSchema
>;