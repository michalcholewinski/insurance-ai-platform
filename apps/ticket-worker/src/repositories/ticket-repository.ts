import type { Ticket } from "../models/ticket";
import type { LlmResponse } from "../providers/llm-provider";

export interface Lease {
    owner: string;
    version: number;
}

export type AcquisitionResult =
    | { status: "ACQUIRED"; lease: Lease }
    | { status: "COMPLETED" }
    | { status: "FAILED" }
    | { status: "BUSY" }
    | { status: "CONFLICT" };

export interface TicketRepository {
    acquire(
        ticket: Ticket,
        owner: string
    ): Promise<AcquisitionResult>;

    complete(
        ticketId: string,
        lease: Lease,
        response: LlmResponse
    ): Promise<void>;

    release(
        ticketId: string,
        lease: Lease
    ): Promise<void>;
}