import type { Ticket } from "../models/ticket";
import type { TriageResult } from "../models/triage-result";

export interface LlmResponse {
    result: TriageResult;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
}

export interface LlmProvider {
    analyze(ticket: Ticket): Promise<LlmResponse>;
}