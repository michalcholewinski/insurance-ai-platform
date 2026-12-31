import { z } from "zod";

export const TicketSchema = z.object({
    ticketId: z.string().min(1).max(128),
    message: z.string().trim().min(1).max(10000)
}).strict();

export type Ticket = z.infer<typeof TicketSchema>;