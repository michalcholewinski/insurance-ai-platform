import { randomUUID } from "node:crypto";

import type { Ticket } from "../models/ticket";
import { TriageResultSchema } from "../models/triage-result";
import type { TicketRepository } from "../repositories/ticket-repository";
import type {
    LlmProvider,
    LlmResponse
} from "../providers/llm-provider";

export type ProcessingOutcome =
    | "PROCESSED"
    | "SKIPPED_COMPLETED"
    | "SKIPPED_FAILED";

export class TicketBusyError extends Error {}

export class TicketConflictError extends Error {}

export class TicketProcessingService {

    constructor(
        private readonly repository: TicketRepository,
        private readonly llmProvider: LlmProvider
    ) {}

    async process(ticket: Ticket): Promise<ProcessingOutcome> {
        const owner = randomUUID();

        const acquisition = await this.repository.acquire(
            ticket,
            owner
        );

        switch (acquisition.status) {
            case "COMPLETED":
                return "SKIPPED_COMPLETED";

            case "FAILED":
                return "SKIPPED_FAILED";

            case "BUSY":
                throw new TicketBusyError("Ticket is already being processed");

            case "CONFLICT":
                throw new TicketConflictError("Ticket payload conflict");

            case "ACQUIRED":
                break;
        }

        const lease = acquisition.lease;

        let response: LlmResponse;

        try {
            response = await this.llmProvider.analyze(ticket);

            response.result = TriageResultSchema.parse(
                response.result
            );

        } catch (error) {
            try {
                await this.repository.release(
                    ticket.ticketId,
                    lease
                );
            } catch (releaseError) {
                throw new AggregateError(
                    [error, releaseError],
                    "Processing and lease release failed"
                );
            }

            throw error;
        }

        await this.repository.complete(
            ticket.ticketId,
            lease,
            response
        );

        return "PROCESSED";
    }
}