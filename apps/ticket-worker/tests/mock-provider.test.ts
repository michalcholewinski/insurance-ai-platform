import { describe, it, expect } from "vitest";
import { MockLlmProvider } from "../src/providers/mock-provider";
import { TriageResultSchema } from "../src/models/triage-result";

describe("MockLlmProvider", () => {

    it("returns a valid structured result", async () => {
        const provider = new MockLlmProvider();

        const response = await provider.analyze({
            ticketId: "ticket-001",
            message: "My apartment has been flooded."
        });

        expect(response.modelId).toBe("mock-v1");
        expect(response.inputTokens).toBe(0);
        expect(response.outputTokens).toBe(0);

        expect(
            TriageResultSchema.safeParse(response.result).success
        ).toBe(true);
    });

});