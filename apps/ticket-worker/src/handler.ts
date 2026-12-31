import type {
    SQSEvent,
    SQSBatchResponse
} from "aws-lambda";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import { TicketSchema } from "./models/ticket";
import { DynamoDbTicketRepository } from "./repositories/dynamodb-ticket-repository";
import { MockLlmProvider } from "./providers/mock-provider";
import { TicketProcessingService } from "./services/ticket-processing-service";

const tableName = process.env.TABLE_NAME;

if (!tableName) {
    throw new Error("TABLE_NAME is required");
}

const client = DynamoDBDocumentClient.from(
    new DynamoDBClient({})
);

const repository = new DynamoDbTicketRepository(
    client,
    tableName,
    60
);

const service = new TicketProcessingService(
    repository,
    new MockLlmProvider()
);

export async function handler(
    event: SQSEvent
): Promise<SQSBatchResponse> {

    const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];

    for (const record of event.Records) {
        try {
            const ticket = TicketSchema.parse(
                JSON.parse(record.body)
            );

            const start = Date.now();

            const outcome = await service.process(ticket);

            console.log(JSON.stringify({
                event: "ticket_processing_finished",
                ticketId: ticket.ticketId,
                messageId: record.messageId,
                outcome,
                durationMs: Date.now() - start
            }));

        } catch (error) {
            console.error(JSON.stringify({
                event: "ticket_processing_failed",
                messageId: record.messageId,
                errorType: error instanceof Error
                    ? error.constructor.name
                    : "UnknownError"
            }));

            batchItemFailures.push({
                itemIdentifier: record.messageId
            });
        }
    }

    return { batchItemFailures };
}