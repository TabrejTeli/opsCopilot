import dotenv from 'dotenv';
import { Queue } from 'bullmq';
import { logger } from '../utils/logger';

dotenv.config();

const redisUrl = new URL(process.env.REDIS_URL || 'redis://localhost:6379');

export const redisConnection = {
    host: redisUrl.hostname,
    port: Number(redisUrl.port || 6379),
    maxRetriesPerRequest: null,
};

export interface IncidentCreatedEvent {
    incidentCode: string;
    title: string;
    severity: 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';
    serviceName: string;
    correlationId: string;
}

export const incidentQueue = new Queue<IncidentCreatedEvent>('incident-events', {
    connection: redisConnection,
    defaultJobOptions: {
        attempts: 3,
        backoff: {
            type: 'exponential',
            delay: 1000,
        },
        removeOnComplete: 100,
        removeOnFail: false,
    },
});

export const closeIncidentQueue = async () => {
    await incidentQueue.close();
    logger.info('BullMQ incident-events queue closed');
};
