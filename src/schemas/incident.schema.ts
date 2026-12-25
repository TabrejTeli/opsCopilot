import { z } from 'zod';

export const createIncidentSchema = z.object({
    body: z.object({
        title: z.string().min(5).max(120),
        description: z.string().min(10),
        severity: z.enum(['SEV1', 'SEV2', 'SEV3', 'SEV4']),
        serviceName: z.string().min(2),
    }),
    headers: z.object({
        'idempotency-key': z.string().uuid().optional(),
    }),
});

export type CreateIncidentInput = z.infer<typeof createIncidentSchema>['body'];
