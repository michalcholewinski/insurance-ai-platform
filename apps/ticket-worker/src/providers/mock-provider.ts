import { performance } from "node:perf_hooks";

import type { Ticket } from "../models/ticket";
import type {
    LlmProvider,
    LlmResponse
} from "./llm-provider";

export class MockLlmProvider implements LlmProvider {

    async analyze(ticket: Ticket): Promise<LlmResponse> {
        const start = performance.now();

        return {
            modelId: "mock-v1",
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: performance.now() - start,

            result: {
                category: "other",
                priority: "low",
                policyNumber: null,
                department: "customer_service",
                summary: `Mock analysis of ticket ${ticket.ticketId}`,
                nextAction: "manual_review",
                humanReviewRequired: true
            }
        };
    }
}