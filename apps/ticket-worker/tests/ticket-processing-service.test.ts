import { describe, it, expect, vi, beforeEach } from "vitest";

import {
    TicketProcessingService,
    TicketBusyError,
    TicketConflictError
} from "../src/services/ticket-processing-service";

import type {
    TicketRepository
} from "../src/repositories/ticket-repository";

import { MockLlmProvider } from "../src/providers/mock-provider";

describe("TicketProcessingService", () => {

    const ticket = {
        ticketId: "ticket-001",
        message: "My apartment has been flooded."
    };

    const lease = {
        owner: "worker-A",
        version: 1
    };

    const repository = {
        acquire: vi.fn<TicketRepository["acquire"]>(),
        complete: vi.fn<TicketRepository["complete"]>(),
        release: vi.fn<TicketRepository["release"]>()
    };

    const provider = new MockLlmProvider();

    const analyze = vi.spyOn(provider, "analyze");

    const service = new TicketProcessingService(
        repository,
        provider
    );

    beforeEach(() => {
        vi.resetAllMocks();

        repository.acquire.mockResolvedValue({
            status: "ACQUIRED",
            lease
        });

        repository.complete.mockResolvedValue(undefined);
        repository.release.mockResolvedValue(undefined);

        analyze.mockImplementation(
            (ticket) => new MockLlmProvider().analyze(ticket)
        );
    });

    it("processes a newly acquired ticket", async () => {
        expect(await service.process(ticket))
            .toBe("PROCESSED");

        expect(analyze).toHaveBeenCalledTimes(1);
        expect(repository.complete).toHaveBeenCalledTimes(1);
    });

    it("does not call LLM for a completed ticket", async () => {
        repository.acquire.mockResolvedValue({
            status: "COMPLETED"
        });

        expect(await service.process(ticket))
            .toBe("SKIPPED_COMPLETED");

        expect(analyze).not.toHaveBeenCalled();
    });

    it("does not call LLM when the ticket is busy", async () => {
        repository.acquire.mockResolvedValue({
            status: "BUSY"
        });

        await expect(service.process(ticket))
            .rejects.toThrow(TicketBusyError);

        expect(analyze).not.toHaveBeenCalled();
    });

    it("rejects conflicting payloads", async () => {
        repository.acquire.mockResolvedValue({
            status: "CONFLICT"
        });

        await expect(service.process(ticket))
            .rejects.toThrow(TicketConflictError);

        expect(analyze).not.toHaveBeenCalled();
    });

    it("releases the lease when LLM fails", async () => {
        analyze.mockRejectedValue(new Error("LLM unavailable"));

        await expect(service.process(ticket))
            .rejects.toThrow("LLM unavailable");

        expect(repository.release)
            .toHaveBeenCalledWith(ticket.ticketId, lease);

        expect(repository.complete).not.toHaveBeenCalled();
    });

    it("does not release the lease on uncertain completion", async () => {
        repository.complete.mockRejectedValue(
            new Error("DynamoDB timeout")
        );

        await expect(service.process(ticket))
            .rejects.toThrow("DynamoDB timeout");

        expect(repository.release).not.toHaveBeenCalled();
    });

});