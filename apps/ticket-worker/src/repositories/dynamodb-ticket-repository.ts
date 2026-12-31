import { createHash } from "node:crypto";

import {
    DynamoDBDocumentClient,
    GetCommand,
    UpdateCommand
} from "@aws-sdk/lib-dynamodb";

import type { Ticket } from "../models/ticket";
import type { LlmResponse } from "../providers/llm-provider";

import type {
    AcquisitionResult,
    Lease,
    TicketRepository
} from "./ticket-repository";

export class DynamoDbTicketRepository
    implements TicketRepository {

    constructor(
        private readonly client: DynamoDBDocumentClient,
        private readonly tableName: string,
        private readonly leaseSeconds = 60
    ) {}

    async acquire(
        ticket: Ticket,
        owner: string
    ): Promise<AcquisitionResult> {

        const now = Math.floor(Date.now() / 1000);

        const inputHash = createHash("sha256")
            .update(ticket.message)
            .digest("hex");

        try {
            const response = await this.client.send(
                new UpdateCommand({
                    TableName: this.tableName,
                    Key: { ticketId: ticket.ticketId },

                    ConditionExpression: `
            attribute_not_exists(ticketId)
            OR (
              #status = :processing
              AND lockedUntil <= :now
              AND inputHash = :inputHash
            )
          `,

                    UpdateExpression: `
            SET #status = :processing,
                lockOwner = :owner,
                lockedUntil = :expiry,
                inputHash = :inputHash
            ADD leaseVersion :one
          `,

                    ExpressionAttributeNames: {
                        "#status": "status"
                    },

                    ExpressionAttributeValues: {
                        ":processing": "PROCESSING",
                        ":now": now,
                        ":owner": owner,
                        ":expiry": now + this.leaseSeconds,
                        ":inputHash": inputHash,
                        ":one": 1
                    },

                    ReturnValues: "ALL_NEW"
                })
            );

            const version = response.Attributes?.leaseVersion;

            if (!Number.isSafeInteger(version) || version < 1) {
                throw new Error("Missing or invalid lease version");
            }

            return {
                status: "ACQUIRED",
                lease: { owner, version }
            };

        } catch (error) {
            if (
                !(error instanceof Error) ||
                error.name !== "ConditionalCheckFailedException"
            ) {
                throw error;
            }

            const response = await this.client.send(
                new GetCommand({
                    TableName: this.tableName,
                    Key: { ticketId: ticket.ticketId },
                    ConsistentRead: true
                })
            );

            const existing = response.Item;

            if (!existing) {
                throw new Error("Ticket state unavailable");
            }

            if (existing.inputHash !== inputHash) {
                return { status: "CONFLICT" };
            }

            switch (existing.status) {
                case "COMPLETED":
                    return { status: "COMPLETED" };

                case "FAILED":
                    return { status: "FAILED" };

                case "PROCESSING":
                    return { status: "BUSY" };

                default:
                    throw new Error("Unknown ticket state");
            }
        }
    }

    async complete(
        ticketId: string,
        lease: Lease,
        response: LlmResponse
    ): Promise<void> {

        await this.client.send(
            new UpdateCommand({
                TableName: this.tableName,
                Key: { ticketId },

                ConditionExpression: `
          #status = :processing
          AND lockOwner = :owner
          AND leaseVersion = :version
        `,

                UpdateExpression: `
          SET #status = :completed,
              #result = :result,
              modelId = :modelId,
              inputTokens = :inputTokens,
              outputTokens = :outputTokens,
              latencyMs = :latencyMs,
              completedAt = :completedAt
          REMOVE lockOwner, lockedUntil
        `,

                ExpressionAttributeNames: {
                    "#status": "status",
                    "#result": "result"
                },

                ExpressionAttributeValues: {
                    ":processing": "PROCESSING",
                    ":completed": "COMPLETED",
                    ":owner": lease.owner,
                    ":version": lease.version,
                    ":result": response.result,
                    ":modelId": response.modelId,
                    ":inputTokens": response.inputTokens,
                    ":outputTokens": response.outputTokens,
                    ":latencyMs": response.latencyMs,
                    ":completedAt": new Date().toISOString()
                }
            })
        );
    }

    async release(
        ticketId: string,
        lease: Lease
    ): Promise<void> {

        await this.client.send(
            new UpdateCommand({
                TableName: this.tableName,
                Key: { ticketId },

                ConditionExpression: `
          #status = :processing
          AND lockOwner = :owner
          AND leaseVersion = :version
        `,

                UpdateExpression: `
          SET lockedUntil = :expired
          REMOVE lockOwner
        `,

                ExpressionAttributeNames: {
                    "#status": "status"
                },

                ExpressionAttributeValues: {
                    ":processing": "PROCESSING",
                    ":owner": lease.owner,
                    ":version": lease.version,
                    ":expired": 0
                }
            })
        );
    }
}